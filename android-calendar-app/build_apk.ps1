param(
  [string]$WorkDir = ""
)
$ErrorActionPreference = "Stop"

$sdk = "C:\Users\binya\AppData\Local\Android\Sdk"
$bt  = "$sdk\build-tools\36.0.0"
$platformJar = "$sdk\platforms\android-36\android.jar"
$jbr = "C:\Program Files\Android\Android Studio\jbr\bin"

$wsRoot = (Get-Location).Path
$srcRoot = Join-Path $wsRoot "android-calendar-app"
$baseApk = Join-Path $wsRoot "BNAPP.apk"

if ([string]::IsNullOrWhiteSpace($WorkDir)) {
  $WorkDir = Join-Path $env:TEMP "bnapp_cal_build"
}

if (Test-Path $WorkDir) { Remove-Item -Recurse -Force $WorkDir }
New-Item -ItemType Directory -Force -Path "$WorkDir\src\com\bnapp\calendar", "$WorkDir\classes", "$WorkDir\dex" | Out-Null

Copy-Item -Force "$srcRoot\src\com\bnapp\calendar\*.java" "$WorkDir\src\com\bnapp\calendar\"

Write-Host "1. Compiling Java sources..."
$javaFiles = Get-ChildItem -Path "$WorkDir\src\com\bnapp\calendar" -Filter "*.java" | ForEach-Object { $_.FullName }
& "$jbr\javac.exe" -encoding UTF-8 --release 11 -classpath $platformJar -d "$WorkDir\classes" $javaFiles
if ($LASTEXITCODE -ne 0) { throw "javac failed" }

Write-Host "2. Converting classes to DEX with d8..."
$classFiles = Get-ChildItem -Recurse "$WorkDir\classes" -Filter "*.class" | ForEach-Object { $_.FullName }
& "$bt\d8.bat" --lib $platformJar --min-api 24 --output "$WorkDir\dex" $classFiles
if ($LASTEXITCODE -ne 0) { throw "d8 failed" }

Write-Host "3. Updating APK archive (AndroidManifest.xml v4.0.0/41 + classes.dex)..."
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$unsignedApk = "$WorkDir\unsigned.apk"
Copy-Item -Force $baseApk $unsignedApk

$zip = [System.IO.Compression.ZipFile]::Open($unsignedApk, [System.IO.Compression.ZipArchiveMode]::Update)

$manEntry = $zip.GetEntry("AndroidManifest.xml")
$ms = New-Object System.IO.MemoryStream
$manStream = $manEntry.Open()
$manStream.CopyTo($ms)
$manStream.Close()
$manBytes = $ms.ToArray()

# Patch versionName ("3.9.1" / "4.0.0" / "4.0.1" -> "4.0.2") in UTF-16LE string pool
$newVerStr = [System.Text.Encoding]::Unicode.GetBytes("4.0.2")
foreach ($verCandidate in @("3.9.1", "4.0.0", "4.0.1", "4.0.2")) {
  $oldVerStr = [System.Text.Encoding]::Unicode.GetBytes($verCandidate)
  for ($i = 0; $i -le $manBytes.Length - $oldVerStr.Length; $i++) {
    $match = $true
    for ($j = 0; $j -lt $oldVerStr.Length; $j++) {
      if ($manBytes[$i + $j] -ne $oldVerStr[$j]) { $match = $false; break }
    }
    if ($match) {
      [Array]::Copy($newVerStr, 0, $manBytes, $i, $newVerStr.Length)
      Write-Host "Patched versionName ($verCandidate -> 4.0.2) at offset $i"
    }
  }
}

# Patch versionCode (40..43 -> 43) in AXML int attribute (08 00 00 10 XX 00 00 00)
for ($i = 0; $i -le $manBytes.Length - 8; $i++) {
  if ($manBytes[$i] -eq 0x08 -and $manBytes[$i+1] -eq 0x00 -and $manBytes[$i+2] -eq 0x00 -and $manBytes[$i+3] -eq 0x10 -and ($manBytes[$i+4] -eq 40 -or $manBytes[$i+4] -eq 41 -or $manBytes[$i+4] -eq 42 -or $manBytes[$i+4] -eq 43) -and $manBytes[$i+5] -eq 0 -and $manBytes[$i+6] -eq 0 -and $manBytes[$i+7] -eq 0) {
    $manBytes[$i+4] = 43
    Write-Host "Patched versionCode -> 43 at offset $($i+4)"
  }
}

$patchedManifestPath = "$WorkDir\AndroidManifest.xml"
[System.IO.File]::WriteAllBytes($patchedManifestPath, $manBytes)

$toRemove = @()
foreach ($e in $zip.Entries) {
  if ($e.FullName -eq "classes.dex" -or $e.FullName -eq "AndroidManifest.xml" -or $e.FullName.StartsWith("META-INF/")) {
    $toRemove += $e
  }
}
foreach ($e in $toRemove) { $e.Delete() }

[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $patchedManifestPath, "AndroidManifest.xml", [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "$WorkDir\dex\classes.dex", "classes.dex", [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
$zip.Dispose()

Write-Host "4. Running zipalign..."
$alignedApk = "$WorkDir\aligned.apk"
& "$bt\zipalign.exe" -f -p 4 $unsignedApk $alignedApk
if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }

Write-Host "5. Signing APK with apksigner..."
$ksPath = Join-Path $srcRoot "bnapp-calendar.jks"
$workKs = "$WorkDir\bnapp-calendar.jks"
Copy-Item -Force $ksPath $workKs

$signedApk = "$WorkDir\BNAPP.apk"
& "$bt\apksigner.bat" sign `
  --ks $workKs `
  --ks-key-alias bnappcalendar `
  --ks-pass pass:bnapp1234 `
  --key-pass pass:bnapp1234 `
  --out $signedApk `
  $alignedApk
if ($LASTEXITCODE -ne 0) { throw "apksigner sign failed" }

Write-Host "6. Verifying APK signature & manifest badging..."
& "$bt\apksigner.bat" verify --verbose $signedApk
if ($LASTEXITCODE -ne 0) { throw "apksigner verify failed" }

& "$bt\aapt2.exe" dump badging $signedApk | Select-Object -First 8

Copy-Item -Force $signedApk $baseApk
$idsig = "$signedApk.idsig"
if (Test-Path $idsig) { Remove-Item -Force $idsig }

Write-Host "SUCCESS! Updated BNAPP.apk size:" (Get-Item $baseApk).Length "bytes"
