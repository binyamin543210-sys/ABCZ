$ErrorActionPreference = "Stop"

$sdk = "C:\Users\binya\AppData\Local\Android\Sdk"
$bt  = "$sdk\build-tools\36.0.0"
$platformJar = "$sdk\platforms\android-36\android.jar"
$jbr = "C:\Program Files\Android\Android Studio\jbr\bin"

$wsRoot = (Get-Location).Path
$srcRoot = Join-Path $wsRoot "android-gihari-launcher"
$work = Join-Path $env:TEMP "bnapp_gihari_build"

if (Test-Path $work) { Remove-Item -Recurse -Force $work }
New-Item -ItemType Directory -Force -Path "$work\res\mipmap-xxhdpi", "$work\res\xml", "$work\src\com\bnapp\gihari", "$work\build\res_compiled", "$work\build\gen", "$work\build\classes", "$work\build\dex" | Out-Null

Copy-Item -Force (Join-Path $srcRoot "AndroidManifest.xml") "$work\AndroidManifest.xml"
Copy-Item -Force (Join-Path $srcRoot "src\com\bnapp\gihari\*.java") "$work\src\com\bnapp\gihari\"
Copy-Item -Force (Join-Path $srcRoot "res\xml\*.xml") "$work\res\xml\"
Copy-Item -Force (Join-Path $wsRoot "icon-192.png") "$work\res\mipmap-xxhdpi\ic_launcher.png"

$wsKs = Join-Path $srcRoot "bnapp-gihari.jks"
$workKs = "$work\bnapp-gihari.jks"
if (Test-Path $wsKs) { Copy-Item -Force $wsKs $workKs }

Write-Host "1. Compiling resources with aapt2..."
& "$bt\aapt2.exe" compile --dir "$work\res" -o "$work\build\res_compiled\res.zip"
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile failed" }

Write-Host "2. Linking resources & manifest..."
& "$bt\aapt2.exe" link `
  -I $platformJar `
  --manifest "$work\AndroidManifest.xml" `
  --java "$work\build\gen" `
  -o "$work\build\unsigned.apk" `
  "$work\build\res_compiled\res.zip"
if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed" }

Write-Host "3. Compiling Java sources..."
$javaFiles = Get-ChildItem "$work\src\com\bnapp\gihari" -Filter "*.java" | ForEach-Object { $_.FullName }
$rFile = Get-ChildItem -Recurse "$work\build\gen" -Filter "R.java" | Select-Object -First 1
if ($rFile) { $javaFiles += $rFile.FullName }
& "$jbr\javac.exe" -encoding UTF-8 --release 11 -classpath $platformJar -d "$work\build\classes" $javaFiles
if ($LASTEXITCODE -ne 0) { throw "javac failed" }

Write-Host "4. Converting classes to DEX with d8..."
$classFiles = Get-ChildItem -Recurse "$work\build\classes" -Filter "*.class" | ForEach-Object { $_.FullName }
& "$bt\d8.bat" --lib $platformJar --min-api 24 --output "$work\build\dex" $classFiles
if ($LASTEXITCODE -ne 0) { throw "d8 failed" }

Write-Host "5. Adding classes.dex to APK..."
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open("$work\build\unsigned.apk", [System.IO.Compression.ZipArchiveMode]::Update)
[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "$work\build\dex\classes.dex", "classes.dex", [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
$zip.Dispose()

Write-Host "6. Running zipalign..."
& "$bt\zipalign.exe" -f -p 4 "$work\build\unsigned.apk" "$work\build\aligned.apk"
if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }

Write-Host "7. Ensuring keystore..."
if (-not (Test-Path $workKs)) {
  & "$jbr\keytool.exe" -genkeypair -v `
    -keystore $workKs `
    -storepass bnapp1234 `
    -keypass bnapp1234 `
    -alias bnappgihari `
    -keyalg RSA -keysize 2048 -validity 10000 `
    -dname "CN=BNAPP Gihari, OU=BNAPP, O=BNAPP, C=IL"
  if ($LASTEXITCODE -ne 0) { throw "keytool failed" }
}

Write-Host "8. Signing APK with apksigner..."
& "$bt\apksigner.bat" sign `
  --ks $workKs `
  --ks-key-alias bnappgihari `
  --ks-pass pass:bnapp1234 `
  --key-pass pass:bnapp1234 `
  --out "$work\BNAPP-Gihari.apk" `
  "$work\build\aligned.apk"
if ($LASTEXITCODE -ne 0) { throw "apksigner sign failed" }

Write-Host "9. Verifying APK signature & manifest..."
& "$bt\apksigner.bat" verify --verbose "$work\BNAPP-Gihari.apk"
if ($LASTEXITCODE -ne 0) { throw "apksigner verify failed" }
& "$bt\aapt2.exe" dump badging "$work\BNAPP-Gihari.apk" | Select-Object -First 14

Copy-Item -Force "$work\BNAPP-Gihari.apk" (Join-Path $wsRoot "BNAPP-Gihari.apk")
Copy-Item -Force $workKs $wsKs
$idsig = Join-Path $wsRoot "BNAPP-Gihari.apk.idsig"
if (Test-Path $idsig) { Remove-Item -Force $idsig }

Write-Host "DONE! Size:" (Get-Item (Join-Path $wsRoot "BNAPP-Gihari.apk")).Length "bytes"
