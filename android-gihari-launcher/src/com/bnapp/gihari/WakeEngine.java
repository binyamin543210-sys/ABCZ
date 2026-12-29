package com.bnapp.gihari;

import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * מנוע מילת-השכמה אישי (ללא ספריות, ללא רשת, ללא עלות):
 * מזהה "הלו ג'יחרי" לפי הקול והמבטא של המשתמש עצמו – משווה את מה שנשמע (MFCC + DTW) להקלטות האימון שלו.
 * קוד נקי בלי תלות באנדרואיד, כדי שאפשר יהיה לבדוק אותו גם על המחשב.
 */
final class WakeEngine {
    static final int SR = 16000;
    static final int HOP = 160;     // 10ms
    static final int FRAME = 400;   // 25ms
    static final int NFFT = 512;
    static final int NMEL = 26;
    static final int DIM = 12;      // מקדמי c1..c12

    static final int MIN_FRAMES = 45;    // 0.45 שנ'
    static final int MAX_FRAMES = 240;   // 2.4 שנ'

    private static final double[] WIN = new double[FRAME];
    private static final double[][] MELFB = new double[NMEL][NFFT / 2 + 1];
    private static final double[][] DCT = new double[DIM][NMEL];

    static {
        for (int i = 0; i < FRAME; i++) WIN[i] = 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (FRAME - 1));
        double fmin = 100, fmax = 7000;
        double mmin = hz2mel(fmin), mmax = hz2mel(fmax);
        double[] pts = new double[NMEL + 2];
        for (int i = 0; i < pts.length; i++) {
            double mel = mmin + (mmax - mmin) * i / (NMEL + 1);
            pts[i] = mel2hz(mel) * NFFT / SR;
        }
        for (int m = 0; m < NMEL; m++) {
            double l = pts[m], c = pts[m + 1], r = pts[m + 2];
            for (int k = 0; k <= NFFT / 2; k++) {
                if (k > l && k < c) MELFB[m][k] = (k - l) / (c - l);
                else if (k >= c && k < r) MELFB[m][k] = (r - k) / (r - c);
            }
        }
        for (int d = 0; d < DIM; d++) {
            for (int m = 0; m < NMEL; m++) {
                DCT[d][m] = Math.cos(Math.PI * (d + 1) * (m + 0.5) / NMEL);
            }
        }
    }

    private WakeEngine() {}

    private static double hz2mel(double f) { return 2595 * Math.log10(1 + f / 700.0); }
    private static double mel2hz(double m) { return 700 * (Math.pow(10, m / 2595.0) - 1); }

    // ------------------------------------------------------------------ תכונות
    static float[][] features(short[] pcm, int n) {
        if (n < FRAME + HOP) return new float[0][];
        int frames = 1 + (n - FRAME) / HOP;
        float[][] out = new float[frames][DIM];
        double[] re = new double[NFFT];
        double[] im = new double[NFFT];
        double[] mel = new double[NMEL];
        for (int f = 0; f < frames; f++) {
            int off = f * HOP;
            double prev = off > 0 ? pcm[off - 1] : 0;
            for (int i = 0; i < FRAME; i++) {
                double x = pcm[off + i];
                re[i] = (x - 0.97 * prev) * WIN[i];
                prev = x;
            }
            for (int i = FRAME; i < NFFT; i++) re[i] = 0;
            for (int i = 0; i < NFFT; i++) im[i] = 0;
            fft(re, im);
            for (int m = 0; m < NMEL; m++) {
                double s = 0;
                double[] fb = MELFB[m];
                for (int k = 0; k <= NFFT / 2; k++) {
                    if (fb[k] != 0) s += (re[k] * re[k] + im[k] * im[k]) * fb[k];
                }
                mel[m] = Math.log(Math.max(s, 1.0));
            }
            for (int d = 0; d < DIM; d++) {
                double c = 0;
                for (int m = 0; m < NMEL; m++) c += DCT[d][m] * mel[m];
                out[f][d] = (float) c;
            }
        }
        // נרמול ממוצע ושונות לכל מקדם (מבטל הבדלי מיקרופון/עוצמה/רעש קבוע)
        for (int d = 0; d < DIM; d++) {
            double mean = 0;
            for (int f = 0; f < frames; f++) mean += out[f][d];
            mean /= frames;
            double var = 0;
            for (int f = 0; f < frames; f++) {
                double x = out[f][d] - mean;
                var += x * x;
            }
            double std = Math.sqrt(var / frames) + 1e-6;
            for (int f = 0; f < frames; f++) out[f][d] = (float) ((out[f][d] - mean) / std);
        }
        return out;
    }

    private static void fft(double[] re, double[] im) {
        int n = re.length;
        for (int i = 1, j = 0; i < n; i++) {
            int bit = n >> 1;
            for (; (j & bit) != 0; bit >>= 1) j ^= bit;
            j ^= bit;
            if (i < j) {
                double tr = re[i]; re[i] = re[j]; re[j] = tr;
                double ti = im[i]; im[i] = im[j]; im[j] = ti;
            }
        }
        for (int len = 2; len <= n; len <<= 1) {
            double ang = -2 * Math.PI / len;
            double wr = Math.cos(ang), wi = Math.sin(ang);
            for (int i = 0; i < n; i += len) {
                double cr = 1, ci = 0;
                for (int k = 0; k < len / 2; k++) {
                    int a = i + k, b = i + k + len / 2;
                    double xr = re[b] * cr - im[b] * ci;
                    double xi = re[b] * ci + im[b] * cr;
                    re[b] = re[a] - xr; im[b] = im[a] - xi;
                    re[a] += xr; im[a] += xi;
                    double ncr = cr * wr - ci * wi;
                    ci = cr * wi + ci * wr;
                    cr = ncr;
                }
            }
        }
    }

    // ------------------------------------------------------------------ DTW
    static double dtw(float[][] a, float[][] b) {
        int n = a.length, m = b.length;
        if (n == 0 || m == 0) return 1e9;
        int band = Math.max(Math.abs(n - m) + 5, Math.max(n, m) / 3);
        double INF = 1e18;
        double[][] D = new double[n + 1][m + 1];
        for (int i = 0; i <= n; i++) for (int j = 0; j <= m; j++) D[i][j] = INF;
        D[0][0] = 0;
        for (int i = 1; i <= n; i++) {
            int jlo = Math.max(1, i - band), jhi = Math.min(m, i + band);
            for (int j = jlo; j <= jhi; j++) {
                double d = 0;
                for (int k = 0; k < DIM; k++) {
                    double x = a[i - 1][k] - b[j - 1][k];
                    d += x * x;
                }
                d = Math.sqrt(d / DIM);
                double best = Math.min(D[i - 1][j] + d, Math.min(D[i][j - 1] + d, D[i - 1][j - 1] + 2 * d));
                D[i][j] = best;
            }
        }
        double r = D[n][m];
        return r >= INF ? 1e9 : r / (n + m);
    }

    // ------------------------------------------------------------------ מודל
    static final class Model {
        final List<float[][]> templates;
        final double dRef;       // מרחק ממוצע בין ההקלטות של המשתמש עצמו
        final int medianLen;

        Model(List<float[][]> t) {
            templates = t;
            double sum = 0;
            int cnt = 0;
            for (int i = 0; i < t.size(); i++) {
                for (int j = i + 1; j < t.size(); j++) {
                    sum += dtw(t.get(i), t.get(j));
                    cnt++;
                }
            }
            dRef = cnt > 0 ? sum / cnt : 1.0;
            List<Integer> lens = new ArrayList<>();
            for (float[][] f : t) lens.add(f.length);
            Collections.sort(lens);
            medianLen = lens.isEmpty() ? 100 : lens.get(lens.size() / 2);
        }

        /** ציון קרבה (נמוך = דומה יותר). 1e9 אם האורך לא מתאים בכלל. */
        double score(float[][] f) {
            if (f.length < MIN_FRAMES || f.length > MAX_FRAMES) return 1e9;
            double ratio = f.length / (double) medianLen;
            if (ratio < 0.55 || ratio > 1.8) return 1e9;
            List<Double> ds = new ArrayList<>();
            for (float[][] t : templates) ds.add(dtw(f, t));
            Collections.sort(ds);
            int k = Math.min(2, ds.size());
            double s = 0;
            for (int i = 0; i < k; i++) s += ds.get(i);
            return s / k;
        }

        double threshold(double mult) { return dRef * mult; }
    }

    // ------------------------------------------------------------------ שמירה / טעינה
    static void saveTemplates(File file, List<float[][]> list) throws Exception {
        try (DataOutputStream out = new DataOutputStream(new FileOutputStream(file))) {
            out.writeInt(list.size());
            for (float[][] f : list) {
                out.writeInt(f.length);
                for (float[] row : f) for (float v : row) out.writeFloat(v);
            }
        }
    }

    static List<float[][]> loadTemplates(File file) {
        List<float[][]> res = new ArrayList<>();
        if (file == null || !file.exists()) return res;
        try (DataInputStream in = new DataInputStream(new FileInputStream(file))) {
            int n = in.readInt();
            for (int i = 0; i < n && i < 20; i++) {
                int frames = in.readInt();
                if (frames <= 0 || frames > 1000) break;
                float[][] f = new float[frames][DIM];
                for (int r = 0; r < frames; r++) for (int d = 0; d < DIM; d++) f[r][d] = in.readFloat();
                res.add(f);
            }
        } catch (Exception ignored) {
        }
        return res;
    }

    // ------------------------------------------------------------------ חיתוך משפטים מתוך זרם אודיו
    interface Listener {
        void onUtterance(short[] pcm, int len);
    }

    static final class Segmenter {
        private final Listener listener;
        private final ArrayDeque<short[]> pre = new ArrayDeque<>();
        private final short[] buf = new short[SR * 4];
        private int len = 0;
        private boolean inSpeech = false;
        private int above = 0;
        private int sinceLoud = 0;
        double floorDb = -60;
        double lastDb = -90;

        Segmenter(Listener l) { listener = l; }

        static double rmsDb(short[] b) {
            double s = 0;
            for (short v : b) s += (double) v * v;
            double rms = Math.sqrt(s / b.length) / 32768.0;
            return 20 * Math.log10(rms + 1e-9);
        }

        private void append(short[] b) {
            int n = Math.min(b.length, buf.length - len);
            if (n > 0) System.arraycopy(b, 0, buf, len, n);
            len += n;
        }

        void feed(short[] block) {
            double e = rmsDb(block);
            lastDb = e;
            if (!inSpeech) {
                if (e < floorDb + 4) floorDb = 0.95 * floorDb + 0.05 * e;
                else floorDb += 0.003 * (e - floorDb);
                floorDb = Math.max(-80, Math.min(-35, floorDb));
                double thr = Math.max(floorDb + 10, -50);
                pre.addLast(block.clone());
                if (pre.size() > 20) pre.removeFirst();
                above = e > thr ? above + 1 : 0;
                if (above >= 3) {
                    inSpeech = true;
                    len = 0;
                    for (short[] p : pre) append(p);
                    pre.clear();
                    sinceLoud = 0;
                    above = 0;
                }
            } else {
                append(block);
                double thr = Math.max(floorDb + 7, -53);
                sinceLoud = e > thr ? 0 : sinceLoud + 1;
                boolean tooLong = len >= SR * 3;
                if (sinceLoud >= 35 || tooLong) {
                    int keep = Math.max(0, len - Math.max(0, sinceLoud - 10) * HOP);
                    int frames = keep / HOP;
                    inSpeech = false;
                    above = 0;
                    if (!tooLong && frames >= MIN_FRAMES && frames <= MAX_FRAMES + 20) {
                        short[] copy = new short[keep];
                        System.arraycopy(buf, 0, copy, 0, keep);
                        len = 0;
                        listener.onUtterance(copy, keep);
                    }
                    len = 0;
                }
            }
        }
    }
}
