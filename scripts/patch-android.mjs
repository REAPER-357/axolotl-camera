// Android patches for AXOLOTL CAM. Safe to re-run: every edit replaces or skips what is already there.
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, copyFileSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CAMERAX = '1.5.1';
const appId = JSON.parse(readFileSync(join(root, 'capacitor.config.json'), 'utf8')).appId;

export const JAVA = {
'ProMath.java': String.raw`package com.axolotl.cam;

/** Small calculations for Pro mode. Plain Java so it can be tested off the phone. */
public final class ProMath {
    private ProMath() {}

    /** CIE XYZ (Y = 1) of a black body light at the given colour temperature. */
    public static double[] whitePoint(double t) {
        t = Math.max(2000, Math.min(12000, t));
        double x = t <= 4000
                ? -0.2661239e9 / (t * t * t) - 0.2343589e6 / (t * t) + 0.8776956e3 / t + 0.179910
                : -3.0258469e9 / (t * t * t) + 2.1070379e6 / (t * t) + 0.2226347e3 / t + 0.240390;
        double y = t <= 2222 ? -1.1063814 * x * x * x - 1.34811020 * x * x + 2.18555832 * x - 0.20219683
                : t <= 4000 ? -0.9549476 * x * x * x - 1.37418593 * x * x + 2.09137015 * x - 0.16748867
                : 3.0817580 * x * x * x - 5.87338670 * x * x + 3.75112997 * x - 0.37001483;
        return new double[]{x / y, 1, (1 - x - y) / y};
    }

    /** Temperature of the standard EXIF/DNG reference illuminant codes. */
    public static double illuminant(int code) {
        switch (code) {
            case 1: case 20: return 5503;
            case 2: return 4200;
            case 3: return 2850;
            case 17: return 2856;
            case 18: return 4874;
            case 19: return 6774;
            case 21: return 6504;
            case 22: return 7504;
            case 23: return 5003;
            case 24: return 3200;
            default: return 5000;
        }
    }

    private static double[] apply(double[][] m, double[] v) {
        double[] out = new double[3];
        for (int r = 0; r < 3; r++) out[r] = m[r][0] * v[0] + m[r][1] * v[1] + m[r][2] * v[2];
        return out;
    }

    /**
     * Red, green and blue gains that make light of temperature t look neutral, from the
     * sensor's own calibration (the DNG method). The second matrix may be null.
     */
    public static float[] gains(double t, double[][] colour1, double[][] cal1, double t1,
                                double[][] colour2, double[][] cal2, double t2) {
        double w = 1;
        if (colour2 != null && t1 != t2) w = Math.max(0, Math.min(1, (1 / t - 1 / t2) / (1 / t1 - 1 / t2)));
        double[] first = apply(cal1, apply(colour1, whitePoint(t)));
        double[] n = first;
        if (colour2 != null) {
            double[] second = apply(cal2, apply(colour2, whitePoint(t)));
            n = new double[3];
            for (int i = 0; i < 3; i++) n[i] = w * first[i] + (1 - w) * second[i];
        }
        if (n[0] <= 0 || n[1] <= 0 || n[2] <= 0) return null;
        double r = n[1] / n[0], b = n[1] / n[2];
        double low = Math.min(1, Math.min(r, b));
        return new float[]{(float) (r / low), (float) (1 / low), (float) (b / low)};
    }

    /** Four 64 bin histograms (red, green, blue, brightness) from RGBA pixels. */
    public static int[][] histogram(byte[] rgba, int width, int height, int rowStride) {
        int[][] h = new int[4][64];
        for (int y = 0; y < height; y += 2) {
            int row = y * rowStride;
            for (int x = 0; x < width; x += 2) {
                int i = row + x * 4;
                int r = rgba[i] & 255, g = rgba[i + 1] & 255, b = rgba[i + 2] & 255;
                h[0][r >> 2]++;
                h[1][g >> 2]++;
                h[2][b >> 2]++;
                h[3][((r * 77 + g * 150 + b * 29) >> 8) >> 2]++;
            }
        }
        return h;
    }

    /** Focus peaking: green wherever neighbouring pixels differ sharply, clear elsewhere. */
    public static int[] peaking(byte[] rgba, int width, int height, int rowStride, int threshold) {
        int[] luma = new int[width * height];
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x++) {
                int i = y * rowStride + x * 4;
                luma[y * width + x] = ((rgba[i] & 255) * 77 + (rgba[i + 1] & 255) * 150 + (rgba[i + 2] & 255) * 29) >> 8;
            }
        }
        int[] out = new int[width * height];
        for (int y = 0; y < height - 1; y++) {
            for (int x = 0; x < width - 1; x++) {
                int i = y * width + x;
                if (Math.abs(luma[i] - luma[i + 1]) + Math.abs(luma[i] - luma[i + width]) > threshold) out[i] = 0xFF39FF6A;
            }
        }
        return out;
    }
}
`,

'Scanner.java': String.raw`package com.axolotl.cam;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.LuminanceSource;
import com.google.zxing.MultiFormatReader;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.ReaderException;
import com.google.zxing.Result;
import com.google.zxing.common.HybridBinarizer;
import java.nio.ByteBuffer;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.Map;

/** Offline QR and barcode reading with ZXing. Only ever used from the analysis thread. */
final class Scanner {
    private final MultiFormatReader reader = new MultiFormatReader();
    private int frame = 0;

    Scanner() {
        Map<DecodeHintType, Object> hints = new EnumMap<>(DecodeHintType.class);
        hints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
        hints.put(DecodeHintType.POSSIBLE_FORMATS, EnumSet.allOf(BarcodeFormat.class));
        reader.setHints(hints);
    }

    /** Takes the brightness plane of a camera frame. Returns null when nothing is found. */
    Result read(ByteBuffer plane, int width, int height, int rowStride) {
        byte[] data = new byte[width * height];
        for (int y = 0; y < height; y++) {
            plane.position(y * rowStride);
            plane.get(data, y * width, width);
        }
        frame++;
        /* Every other frame is turned a quarter so upright barcodes are read too. */
        if ((frame & 1) == 0) {
            byte[] turned = new byte[data.length];
            for (int y = 0; y < height; y++) {
                for (int x = 0; x < width; x++) turned[x * height + (height - 1 - y)] = data[y * width + x];
            }
            data = turned;
            int swap = width;
            width = height;
            height = swap;
        }
        LuminanceSource source = new PlanarYUVLuminanceSource(data, width, height, 0, 0, width, height, false);
        if (frame % 4 >= 2) source = source.invert();
        try {
            return reader.decodeWithState(new BinaryBitmap(new HybridBinarizer(source)));
        } catch (ReaderException e) {
            return null;
        } finally {
            reader.reset();
        }
    }
}
`,

'MainActivity.java': String.raw`package com.axolotl.cam;

import android.os.Bundle;
import android.view.KeyEvent;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AxCamPlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (AxCamPlugin.handleKey(event)) return true;
        return super.dispatchKeyEvent(event);
    }
}
`,

'AxCamPlugin.java': String.raw`package com.axolotl.cam;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorMatrix;
import android.graphics.ColorMatrixColorFilter;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraMetadata;
import android.hardware.camera2.CaptureResult;
import android.hardware.camera2.TotalCaptureResult;
import android.hardware.camera2.params.ColorSpaceTransform;
import android.hardware.camera2.params.RggbChannelVector;
import android.util.Base64;
import android.util.Rational;
import android.util.Size;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.hardware.camera2.CaptureRequest;
import android.media.MediaActionSound;
import android.net.Uri;
import android.os.SystemClock;
import android.util.Range;
import android.view.KeyEvent;
import android.view.OrientationEventListener;
import android.view.Surface;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.camera.camera2.interop.Camera2CameraControl;
import androidx.camera.camera2.interop.Camera2CameraInfo;
import androidx.camera.camera2.interop.Camera2Interop;
import androidx.camera.camera2.interop.CaptureRequestOptions;
import androidx.camera.camera2.interop.ExperimentalCamera2Interop;
import androidx.camera.core.AspectRatio;
import androidx.camera.core.Camera;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.ExposureState;
import androidx.camera.core.FocusMeteringAction;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.ImageCapture;
import androidx.camera.core.ImageCaptureException;
import androidx.camera.core.ImageProxy;
import androidx.camera.core.MeteringPoint;
import androidx.camera.core.MirrorMode;
import androidx.camera.core.Preview;
import androidx.camera.core.UseCaseGroup;
import androidx.camera.core.ZoomState;
import androidx.camera.core.resolutionselector.AspectRatioStrategy;
import androidx.camera.core.resolutionselector.ResolutionSelector;
import androidx.camera.core.resolutionselector.ResolutionStrategy;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.video.FallbackStrategy;
import androidx.camera.video.FileOutputOptions;
import androidx.camera.video.PendingRecording;
import androidx.camera.video.Quality;
import androidx.camera.video.QualitySelector;
import androidx.camera.video.Recorder;
import androidx.camera.video.Recording;
import androidx.camera.video.VideoCapture;
import androidx.camera.video.VideoRecordEvent;
import androidx.camera.view.PreviewView;
import androidx.core.content.ContextCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.common.util.concurrent.ListenableFuture;
import com.google.zxing.Result;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.RandomAccessFile;
import java.nio.ByteBuffer;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;

@CapacitorPlugin(name = "AxCam", permissions = {
        @Permission(strings = {Manifest.permission.CAMERA}, alias = "camera"),
        @Permission(strings = {Manifest.permission.RECORD_AUDIO}, alias = "mic")
})
public class AxCamPlugin extends Plugin implements SensorEventListener {
    private static AxCamPlugin instance;

    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private ProcessCameraProvider provider;
    private PreviewView previewView;
    private android.widget.FrameLayout holder;
    private Camera camera;
    private ImageCapture imageCapture;
    private VideoCapture<Recorder> videoCapture;
    private Recording recording;
    private MediaActionSound sound;
    private SensorManager sensors;
    private OrientationEventListener orientation;
    private int rotation = Surface.ROTATION_0;
    private long lastLevel = 0;
    private boolean front = false;
    private volatile boolean captureKeys = false;
    private final ExecutorService analysis = Executors.newSingleThreadExecutor();
    private final Scanner scanner = new Scanner();
    private volatile boolean scanPaused = false;
    private volatile boolean wantHistogram = false;
    private volatile boolean wantPeaking = false;
    private long lastAssist = 0;
    private boolean proMode = false;
    /* manual settings; zero or negative means automatic */
    private boolean aeLock = false;
    private int manualIso = 0;
    private long manualShutter = 0;
    private float manualFocus = -1;
    private int awbMode = CameraMetadata.CONTROL_AWB_MODE_AUTO;
    private int kelvin = 0;
    /* what the camera is actually doing, from its capture results */
    private volatile int meteredIso = 0;
    private volatile long meteredShutter = 0;
    private volatile ColorSpaceTransform meteredTransform;
    private long lastMeter = 0;

    @Override
    public void load() {
        instance = this;
        sound = new MediaActionSound();
        sensors = (SensorManager) getContext().getSystemService(Context.SENSOR_SERVICE);
        File[] leftovers = workDir().listFiles();
        if (leftovers != null) for (File f : leftovers) if (!f.delete()) f.deleteOnExit();
        orientation = new OrientationEventListener(getContext()) {
            @Override
            public void onOrientationChanged(int deg) {
                if (deg == ORIENTATION_UNKNOWN) return;
                int near = ((deg + 45) / 90 * 90) % 360;
                int diff = Math.abs(deg - near);
                if (Math.min(diff, 360 - diff) > 30) return;
                int next = near == 90 ? Surface.ROTATION_270 : near == 180 ? Surface.ROTATION_180
                        : near == 270 ? Surface.ROTATION_90 : Surface.ROTATION_0;
                if (next == rotation) return;
                rotation = next;
                if (imageCapture != null) imageCapture.setTargetRotation(rotation);
                if (videoCapture != null && recording == null) videoCapture.setTargetRotation(rotation);
                JSObject o = new JSObject();
                o.put("icons", near == 270 ? 90 : near == 90 ? -90 : near);
                notifyListeners("orient", o);
            }
        };
        getActivity().runOnUiThread(() -> {
            WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getActivity().getWindow(),
                    getActivity().getWindow().getDecorView());
            bars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            bars.hide(WindowInsetsCompat.Type.systemBars());
            getActivity().getOnBackPressedDispatcher().addCallback(getActivity(), new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() { notifyListeners("back", new JSObject()); }
            });
        });
        startSensors();
    }

    private void startSensors() {
        if (orientation.canDetectOrientation()) orientation.enable();
        Sensor s = sensors.getDefaultSensor(Sensor.TYPE_GRAVITY);
        if (s == null) s = sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        if (s != null) sensors.registerListener(this, s, SensorManager.SENSOR_DELAY_UI);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (orientation != null) startSensors();
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        if (recording != null) { recording.stop(); recording = null; }
        if (orientation != null) orientation.disable();
        if (sensors != null) sensors.unregisterListener(this);
    }

    @Override
    protected void handleOnDestroy() {
        if (instance == this) instance = null;
        if (sound != null) sound.release();
        worker.shutdown();
        analysis.shutdown();
        super.handleOnDestroy();
    }

    @Override
    public void onSensorChanged(SensorEvent e) {
        long now = SystemClock.elapsedRealtime();
        if (now - lastLevel < 80) return;
        lastLevel = now;
        double x = e.values[0], y = e.values[1];
        JSObject o = new JSObject();
        o.put("roll", Math.toDegrees(Math.atan2(x, y)));
        o.put("flat", Math.hypot(x, y) < 3.5);
        notifyListeners("level", o);
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {}

    static boolean handleKey(KeyEvent e) {
        AxCamPlugin p = instance;
        if (p == null || !p.captureKeys) return false;
        int code = e.getKeyCode();
        if (code != KeyEvent.KEYCODE_VOLUME_UP && code != KeyEvent.KEYCODE_VOLUME_DOWN) return false;
        if (e.getAction() == KeyEvent.ACTION_DOWN && e.getRepeatCount() == 0) {
            JSObject o = new JSObject();
            o.put("dir", code == KeyEvent.KEYCODE_VOLUME_UP ? 1 : -1);
            p.notifyListeners("volume", o);
        }
        return true;
    }

    private File workDir() {
        File d = new File(getContext().getCacheDir(), "capture");
        if (!d.isDirectory() && !d.mkdirs()) return getContext().getCacheDir();
        return d;
    }

    /* ---------- permissions ---------- */

    @PluginMethod
    public void permissions(PluginCall call) {
        String want = call.getString("name", "camera");
        if (getPermissionState(want) == PermissionState.GRANTED) answer(call);
        else requestPermissionForAlias(want, call, "permissionDone");
    }

    @PermissionCallback
    private void permissionDone(PluginCall call) { answer(call); }

    private void answer(PluginCall call) {
        JSObject o = new JSObject();
        o.put("granted", getPermissionState(call.getString("name", "camera")) == PermissionState.GRANTED);
        call.resolve(o);
    }

    /* ---------- preview and binding ---------- */

    private void place(PluginCall call) {
        JSObject r = call.getObject("rect");
        WebView web = getBridge().getWebView();
        ViewGroup parent = (ViewGroup) web.getParent();
        if (holder == null) {
            holder = new android.widget.FrameLayout(getContext());
            previewView = new PreviewView(getContext());
            previewView.setImplementationMode(PreviewView.ImplementationMode.COMPATIBLE);
            previewView.setScaleType(PreviewView.ScaleType.FILL_CENTER);
            holder.addView(previewView, new android.widget.FrameLayout.LayoutParams(-1, -1));
            holder.setClipChildren(true);
            parent.addView(holder, 0);
            parent.setBackgroundColor(Color.BLACK);
            web.setBackgroundColor(Color.TRANSPARENT);
        }
        if (r == null) return;
        double vw = r.optDouble("vw", 0);
        double k = vw > 0 ? web.getWidth() / vw : getContext().getResources().getDisplayMetrics().density;
        ViewGroup.MarginLayoutParams lp = (ViewGroup.MarginLayoutParams) holder.getLayoutParams();
        lp.width = (int) Math.round(r.optDouble("w") * k);
        lp.height = (int) Math.round(r.optDouble("h") * k);
        lp.leftMargin = (int) Math.round(web.getLeft() - parent.getPaddingLeft() + r.optDouble("x") * k);
        lp.topMargin = (int) Math.round(web.getTop() - parent.getPaddingTop() + r.optDouble("y") * k);
        holder.setLayoutParams(lp);
    }

    private static Quality quality(String q) {
        if ("2160".equals(q)) return Quality.UHD;
        if ("720".equals(q)) return Quality.HD;
        if ("480".equals(q)) return Quality.SD;
        return Quality.FHD;
    }

    @PluginMethod
    public void open(PluginCall call) {
        if (getPermissionState("camera") != PermissionState.GRANTED) { call.reject("Camera permission is off"); return; }
        ListenableFuture<ProcessCameraProvider> future = ProcessCameraProvider.getInstance(getContext());
        future.addListener(() -> {
            try {
                provider = future.get();
                if (recording != null) { call.reject("Stop recording first"); return; }
                place(call);
                applyFilter(call.getArray("filter"));
                holder.setVisibility(View.VISIBLE);
                holder.post(() -> bind(call));
            } catch (Exception e) {
                call.reject("Camera failed to start: " + e.getMessage());
            }
        }, ContextCompat.getMainExecutor(getContext()));
    }

    private void bind(PluginCall call) {
        try {
            provider.unbindAll();
            camera = null; imageCapture = null; videoCapture = null;
            resetManual();
            front = "front".equals(call.getString("facing"));
            CameraSelector selector = front ? CameraSelector.DEFAULT_FRONT_CAMERA : CameraSelector.DEFAULT_BACK_CAMERA;
            if (!provider.hasCamera(selector)) { call.reject("This device has no such camera"); return; }
            String mode = call.getString("mode", "photo");
            boolean video = "video".equals(mode);
            boolean scan = "scan".equals(mode);
            proMode = "pro".equals(mode);
            scanPaused = false;
            wantHistogram = false;
            wantPeaking = false;
            int ratio = !video && "4:3".equals(call.getString("capture")) ? AspectRatio.RATIO_4_3 : AspectRatio.RATIO_16_9;
            ResolutionSelector resolution = new ResolutionSelector.Builder()
                    .setAspectRatioStrategy(new AspectRatioStrategy(ratio, AspectRatioStrategy.FALLBACK_RULE_AUTO))
                    .build();
            Preview.Builder previewBuilder = new Preview.Builder().setResolutionSelector(resolution);
            if (proMode) watchResults(previewBuilder);
            Preview preview = previewBuilder.build();
            preview.setSurfaceProvider(previewView.getSurfaceProvider());
            boolean reencode = Boolean.TRUE.equals(call.getBoolean("reencode", false));
            int jpeg = Math.max(80, Math.min(100, call.getInt("jpegQuality", 95)));
            imageCapture = new ImageCapture.Builder()
                    .setResolutionSelector(resolution)
                    .setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY)
                    .setJpegQuality(reencode ? 100 : jpeg)
                    .setTargetRotation(rotation)
                    .build();
            String fpsNote = "";
            boolean stabilized = false;
            if (video) {
                Quality q = quality(call.getString("quality", "1080"));
                Recorder.Builder rb = new Recorder.Builder()
                        .setQualitySelector(QualitySelector.from(q, FallbackStrategy.higherQualityOrLowerThan(q)))
                        .setAspectRatio(AspectRatio.RATIO_16_9);
                int bitrate = call.getInt("bitrate", 0);
                if (bitrate > 0) rb.setTargetVideoEncodingBitRate(bitrate);
                VideoCapture.Builder<Recorder> vb = new VideoCapture.Builder<>(rb.build())
                        .setTargetRotation(rotation)
                        .setMirrorMode(Boolean.TRUE.equals(call.getBoolean("mirror", false))
                                ? MirrorMode.MIRROR_MODE_ON_FRONT_ONLY : MirrorMode.MIRROR_MODE_OFF);
                int fps = call.getInt("fps", 30);
                Range<Integer> wanted = new Range<>(fps, fps);
                if (provider.getCameraInfo(selector).getSupportedFrameRateRanges().contains(wanted)) vb.setTargetFrameRate(wanted);
                else fpsNote = fps + " fps is not offered by this camera, using automatic";
                if (Boolean.TRUE.equals(call.getBoolean("stabilize", false))
                        && Recorder.getVideoCapabilities(provider.getCameraInfo(selector)).isStabilizationSupported()) {
                    vb.setVideoStabilizationEnabled(true);
                    stabilized = true;
                }
                videoCapture = vb.build();
            }
            ImageAnalysis analyser = null;
            if (scan || proMode) {
                Size size = scan ? new Size(1280, 960) : new Size(640, 480);
                ImageAnalysis.Builder ab = new ImageAnalysis.Builder()
                        .setResolutionSelector(new ResolutionSelector.Builder()
                                .setAspectRatioStrategy(new AspectRatioStrategy(ratio, AspectRatioStrategy.FALLBACK_RULE_AUTO))
                                .setResolutionStrategy(new ResolutionStrategy(size,
                                        ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER))
                                .build())
                        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                        .setTargetRotation(Surface.ROTATION_0);
                if (proMode) ab.setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888);
                analyser = ab.build();
                if (scan) analyser.setAnalyzer(analysis, this::scanFrame);
                else analyser.setAnalyzer(analysis, this::assistFrame);
            }
            if (scan) imageCapture = null;
            boolean snapshot = true;
            UseCaseGroup.Builder group = new UseCaseGroup.Builder().addUseCase(preview);
            if (imageCapture != null) group.addUseCase(imageCapture);
            if (videoCapture != null) group.addUseCase(videoCapture);
            if (analyser != null) group.addUseCase(analyser);
            try {
                camera = provider.bindToLifecycle(getActivity(), selector, group.build());
            } catch (IllegalArgumentException e) {
                if (videoCapture == null && !(proMode && analyser != null)) throw e;
                provider.unbindAll();
                UseCaseGroup.Builder smaller = new UseCaseGroup.Builder().addUseCase(preview);
                if (videoCapture != null) {
                    imageCapture = null;
                    snapshot = false;
                    smaller.addUseCase(videoCapture);
                } else {
                    analyser = null;
                    smaller.addUseCase(imageCapture);
                }
                camera = provider.bindToLifecycle(getActivity(), selector, smaller.build());
            }
            clearInterop();
            applyFlash(call.getString("flash", "off"));
            JSObject o = new JSObject();
            ZoomState z = camera.getCameraInfo().getZoomState().getValue();
            o.put("minZoom", z != null ? z.getMinZoomRatio() : 1);
            o.put("maxZoom", z != null ? z.getMaxZoomRatio() : 1);
            ExposureState ev = camera.getCameraInfo().getExposureState();
            o.put("evMin", ev.isExposureCompensationSupported() ? ev.getExposureCompensationRange().getLower() : 0);
            o.put("evMax", ev.isExposureCompensationSupported() ? ev.getExposureCompensationRange().getUpper() : 0);
            o.put("evStep", ev.getExposureCompensationStep().doubleValue());
            o.put("hasFlash", camera.getCameraInfo().hasFlashUnit());
            o.put("snapshot", snapshot);
            o.put("stabilized", stabilized);
            o.put("note", fpsNote);
            o.put("analysis", analyser != null);
            if (proMode) o.put("pro", proLimits());
            call.resolve(o);
        } catch (Exception e) {
            call.reject("This camera cannot use those settings: " + e.getMessage());
        }
    }

    private void applyFlash(String flash) {
        if (camera == null) return;
        boolean has = camera.getCameraInfo().hasFlashUnit();
        camera.getCameraControl().enableTorch(has && "torch".equals(flash));
        if (imageCapture != null) {
            imageCapture.setFlashMode(!has ? ImageCapture.FLASH_MODE_OFF
                    : "on".equals(flash) ? ImageCapture.FLASH_MODE_ON
                    : "auto".equals(flash) ? ImageCapture.FLASH_MODE_AUTO : ImageCapture.FLASH_MODE_OFF);
        }
    }

    private static float[] matrix(JSONArray a) {
        if (a == null || a.length() != 20) return null;
        float[] m = new float[20];
        boolean identity = true;
        for (int i = 0; i < 20; i++) {
            m[i] = (float) a.optDouble(i, 0);
            if (Math.abs(m[i] - (i % 6 == 0 ? 1f : 0f)) > 0.0001f) identity = false;
        }
        return identity ? null : m;
    }

    private void applyFilter(JSONArray a) {
        if (holder == null) return;
        float[] m = matrix(a);
        if (m == null) { holder.setLayerType(View.LAYER_TYPE_NONE, null); return; }
        Paint p = new Paint();
        p.setColorFilter(new ColorMatrixColorFilter(new ColorMatrix(m)));
        holder.setLayerType(View.LAYER_TYPE_HARDWARE, p);
        holder.setLayerPaint(p);
    }

    @PluginMethod
    public void setFilter(PluginCall call) {
        getActivity().runOnUiThread(() -> { applyFilter(call.getArray("filter")); call.resolve(); });
    }

    @PluginMethod
    public void setFlash(PluginCall call) {
        getActivity().runOnUiThread(() -> { applyFlash(call.getString("flash", "off")); call.resolve(); });
    }

    @PluginMethod
    public void setZoom(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (camera != null) {
                ZoomState z = camera.getCameraInfo().getZoomState().getValue();
                float ratio = call.getFloat("ratio", 1f);
                if (z != null) ratio = Math.max(z.getMinZoomRatio(), Math.min(z.getMaxZoomRatio(), ratio));
                camera.getCameraControl().setZoomRatio(ratio);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setExposure(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (camera != null && camera.getCameraInfo().getExposureState().isExposureCompensationSupported()) {
                Range<Integer> r = camera.getCameraInfo().getExposureState().getExposureCompensationRange();
                camera.getCameraControl().setExposureCompensationIndex(r.clamp(call.getInt("index", 0)));
            }
            call.resolve();
        });
    }

    /* ---------- manual controls ---------- */

    private void resetManual() {
        aeLock = false; manualIso = 0; manualShutter = 0; manualFocus = -1; kelvin = 0;
        awbMode = CameraMetadata.CONTROL_AWB_MODE_AUTO;
        meteredIso = 0; meteredShutter = 0; meteredTransform = null;
    }

    @OptIn(markerClass = ExperimentalCamera2Interop.class)
    private <T> T trait(CameraCharacteristics.Key<T> key) {
        return Camera2CameraInfo.from(camera.getCameraInfo()).getCameraCharacteristic(key);
    }

    private boolean capability(int wanted) {
        int[] all = trait(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES);
        if (all != null) for (int c : all) if (c == wanted) return true;
        return false;
    }

    private boolean canSetKelvin() {
        return capability(CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_MANUAL_POST_PROCESSING)
                && trait(CameraCharacteristics.SENSOR_COLOR_TRANSFORM1) != null
                && trait(CameraCharacteristics.SENSOR_REFERENCE_ILLUMINANT1) != null;
    }

    private JSObject proLimits() {
        JSObject o = new JSObject();
        Range<Integer> iso = trait(CameraCharacteristics.SENSOR_INFO_SENSITIVITY_RANGE);
        Range<Long> time = trait(CameraCharacteristics.SENSOR_INFO_EXPOSURE_TIME_RANGE);
        boolean manual = capability(CameraMetadata.REQUEST_AVAILABLE_CAPABILITIES_MANUAL_SENSOR) && iso != null && time != null;
        o.put("manual", manual);
        if (manual) {
            o.put("isoMin", iso.getLower().intValue());
            o.put("isoMax", iso.getUpper().intValue());
            o.put("shutterMin", time.getLower().longValue());
            o.put("shutterMax", time.getUpper().longValue());
        }
        Float near = trait(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE);
        o.put("focusMax", near != null ? near.doubleValue() : 0);
        JSArray modes = new JSArray();
        int[] awb = trait(CameraCharacteristics.CONTROL_AWB_AVAILABLE_MODES);
        if (awb != null) for (int m : awb) modes.put(m);
        o.put("awb", modes);
        o.put("kelvin", canSetKelvin());
        return o;
    }

    @OptIn(markerClass = ExperimentalCamera2Interop.class)
    private void watchResults(Preview.Builder builder) {
        new Camera2Interop.Extender<>(builder).setSessionCaptureCallback(new CameraCaptureSession.CaptureCallback() {
            @Override
            public void onCaptureCompleted(@NonNull CameraCaptureSession session,
                    @NonNull android.hardware.camera2.CaptureRequest request, @NonNull TotalCaptureResult result) {
                Integer iso = result.get(CaptureResult.SENSOR_SENSITIVITY);
                Long time = result.get(CaptureResult.SENSOR_EXPOSURE_TIME);
                ColorSpaceTransform transform = result.get(CaptureResult.COLOR_CORRECTION_TRANSFORM);
                if (iso != null) meteredIso = iso;
                if (time != null) meteredShutter = time;
                if (transform != null) {
                    boolean first = meteredTransform == null;
                    meteredTransform = transform;
                    /* a Kelvin value chosen before the first frame can be applied now */
                    if (first && kelvin > 0) getActivity().runOnUiThread(() -> applyInterop());
                }
                long now = SystemClock.elapsedRealtime();
                if (now - lastMeter > 400) {
                    lastMeter = now;
                    JSObject o = new JSObject();
                    o.put("iso", meteredIso);
                    o.put("shutter", meteredShutter);
                    notifyListeners("meter", o);
                }
            }
        });
    }

    private static double[][] matrix3(ColorSpaceTransform t) {
        double[][] m = new double[3][3];
        for (int row = 0; row < 3; row++) {
            for (int col = 0; col < 3; col++) {
                Rational r = t == null ? null : t.getElement(col, row);
                m[row][col] = r == null ? (row == col ? 1 : 0) : r.doubleValue();
            }
        }
        return m;
    }

    private float[] kelvinGains(int t) {
        ColorSpaceTransform first = trait(CameraCharacteristics.SENSOR_COLOR_TRANSFORM1);
        ColorSpaceTransform second = trait(CameraCharacteristics.SENSOR_COLOR_TRANSFORM2);
        Integer light1 = trait(CameraCharacteristics.SENSOR_REFERENCE_ILLUMINANT1);
        Byte light2 = trait(CameraCharacteristics.SENSOR_REFERENCE_ILLUMINANT2);
        if (first == null || light1 == null) return null;
        boolean two = second != null && light2 != null;
        return ProMath.gains(t,
                matrix3(first), matrix3(trait(CameraCharacteristics.SENSOR_CALIBRATION_TRANSFORM1)), ProMath.illuminant(light1),
                two ? matrix3(second) : null,
                two ? matrix3(trait(CameraCharacteristics.SENSOR_CALIBRATION_TRANSFORM2)) : null,
                two ? ProMath.illuminant(light2 & 255) : 0);
    }

    @OptIn(markerClass = ExperimentalCamera2Interop.class)
    private void clearInterop() {
        if (camera != null) Camera2CameraControl.from(camera.getCameraControl()).clearCaptureRequestOptions();
    }

    /** Sends every override at once, because each call replaces the previous set. */
    @OptIn(markerClass = ExperimentalCamera2Interop.class)
    private void applyInterop() {
        if (camera == null) return;
        CaptureRequestOptions.Builder b = new CaptureRequestOptions.Builder();
        if (manualIso > 0 && manualShutter > 0) {
            b.setCaptureRequestOption(CaptureRequest.CONTROL_AE_MODE, CameraMetadata.CONTROL_AE_MODE_OFF);
            b.setCaptureRequestOption(CaptureRequest.SENSOR_SENSITIVITY, manualIso);
            b.setCaptureRequestOption(CaptureRequest.SENSOR_EXPOSURE_TIME, manualShutter);
            b.setCaptureRequestOption(CaptureRequest.SENSOR_FRAME_DURATION, Math.max(manualShutter, 33333333L));
        } else if (aeLock) {
            b.setCaptureRequestOption(CaptureRequest.CONTROL_AE_LOCK, true);
        }
        if (manualFocus >= 0) {
            b.setCaptureRequestOption(CaptureRequest.CONTROL_AF_MODE, CameraMetadata.CONTROL_AF_MODE_OFF);
            b.setCaptureRequestOption(CaptureRequest.LENS_FOCUS_DISTANCE, manualFocus);
        }
        float[] gains = kelvin > 0 && meteredTransform != null ? kelvinGains(kelvin) : null;
        if (gains != null) {
            b.setCaptureRequestOption(CaptureRequest.CONTROL_AWB_MODE, CameraMetadata.CONTROL_AWB_MODE_OFF);
            b.setCaptureRequestOption(CaptureRequest.COLOR_CORRECTION_MODE, CameraMetadata.COLOR_CORRECTION_MODE_TRANSFORM_MATRIX);
            b.setCaptureRequestOption(CaptureRequest.COLOR_CORRECTION_TRANSFORM, meteredTransform);
            b.setCaptureRequestOption(CaptureRequest.COLOR_CORRECTION_GAINS,
                    new RggbChannelVector(gains[0], gains[1], gains[1], gains[2]));
        } else if (awbMode != CameraMetadata.CONTROL_AWB_MODE_AUTO) {
            b.setCaptureRequestOption(CaptureRequest.CONTROL_AWB_MODE, awbMode);
        }
        Camera2CameraControl.from(camera.getCameraControl()).setCaptureRequestOptions(b.build());
    }

    /** Takes the whole Pro state and answers with the values actually in use. */
    @PluginMethod
    public void setPro(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (camera == null || !proMode) { call.reject("Pro mode is not ready"); return; }
            try {
                JSObject limits = proLimits();
                int iso = (int) call.getData().optDouble("iso", 0);
                long shutter = (long) call.getData().optDouble("shutter", 0);
                if (limits.optBoolean("manual") && (iso > 0 || shutter > 0)) {
                    if (iso <= 0) iso = meteredIso > 0 ? meteredIso : 100;
                    if (shutter <= 0) shutter = meteredShutter > 0 ? meteredShutter : 16666667L;
                    manualIso = Math.max(limits.optInt("isoMin"), Math.min(limits.optInt("isoMax"), iso));
                    manualShutter = Math.max(limits.optLong("shutterMin"), Math.min(limits.optLong("shutterMax"), shutter));
                } else {
                    manualIso = 0;
                    manualShutter = 0;
                }
                float focus = (float) call.getData().optDouble("focus", -1);
                float near = (float) limits.optDouble("focusMax", 0);
                manualFocus = focus >= 0 && near > 0 ? Math.min(focus, near) : -1;
                awbMode = call.getData().optInt("awb", CameraMetadata.CONTROL_AWB_MODE_AUTO);
                kelvin = limits.optBoolean("kelvin") ? call.getData().optInt("kelvin", 0) : 0;
                applyInterop();
                JSObject o = new JSObject();
                o.put("iso", manualIso);
                o.put("shutter", manualShutter);
                call.resolve(o);
            } catch (Exception e) {
                call.reject("This camera refused that setting: " + e.getMessage());
            }
        });
    }

    /* ---------- live analysis: histogram, focus peaking, scanner ---------- */

    private void scanFrame(ImageProxy image) {
        try {
            if (scanPaused) return;
            ImageProxy.PlaneProxy plane = image.getPlanes()[0];
            Result found = scanner.read(plane.getBuffer(), image.getWidth(), image.getHeight(), plane.getRowStride());
            if (found != null && found.getText() != null) {
                scanPaused = true;
                JSObject o = new JSObject();
                o.put("text", found.getText());
                o.put("format", found.getBarcodeFormat().toString());
                notifyListeners("code", o);
            }
        } catch (RuntimeException e) {
            android.util.Log.w("AxCam", "Scan frame skipped", e);
        } finally {
            image.close();
        }
    }

    private void assistFrame(ImageProxy image) {
        try {
            long now = SystemClock.elapsedRealtime();
            if ((!wantHistogram && !wantPeaking) || now - lastAssist < 160) return;
            lastAssist = now;
            ImageProxy.PlaneProxy plane = image.getPlanes()[0];
            ByteBuffer buf = plane.getBuffer();
            byte[] rgba = new byte[buf.remaining()];
            buf.get(rgba);
            int w = image.getWidth(), h = image.getHeight(), stride = plane.getRowStride();
            if (wantHistogram) {
                int[][] bins = ProMath.histogram(rgba, w, h, stride);
                String[] names = {"r", "g", "b", "l"};
                JSObject o = new JSObject();
                for (int c = 0; c < 4; c++) {
                    JSArray a = new JSArray();
                    for (int v : bins[c]) a.put(v);
                    o.put(names[c], a);
                }
                notifyListeners("histogram", o);
            }
            if (wantPeaking) {
                Bitmap edges = Bitmap.createBitmap(ProMath.peaking(rgba, w, h, stride, 44), w, h, Bitmap.Config.ARGB_8888);
                Matrix m = new Matrix();
                m.postRotate(image.getImageInfo().getRotationDegrees());
                if (front) m.postScale(-1, 1);
                Bitmap upright = Bitmap.createBitmap(edges, 0, 0, w, h, m, false);
                ByteArrayOutputStream png = new ByteArrayOutputStream();
                upright.compress(Bitmap.CompressFormat.PNG, 100, png);
                JSObject o = new JSObject();
                o.put("data", "data:image/png;base64," + Base64.encodeToString(png.toByteArray(), Base64.NO_WRAP));
                notifyListeners("peaking", o);
            }
        } catch (RuntimeException e) {
            android.util.Log.w("AxCam", "Assist frame skipped", e);
        } finally {
            image.close();
        }
    }

    @PluginMethod
    public void setAssist(PluginCall call) {
        wantHistogram = Boolean.TRUE.equals(call.getBoolean("histogram", false));
        wantPeaking = Boolean.TRUE.equals(call.getBoolean("peaking", false));
        call.resolve();
    }

    @PluginMethod
    public void resumeScan(PluginCall call) {
        scanPaused = false;
        call.resolve();
    }

    /** Copies scanned text. Nothing is ever opened automatically. */
    @PluginMethod
    public void copy(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            android.content.ClipboardManager board =
                    (android.content.ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
            board.setPrimaryClip(android.content.ClipData.newPlainText("Scanned code", call.getString("text", "")));
            call.resolve();
        });
    }

    /** x and y are 0 to 1 within the preview. lock holds focus and exposure. */
    @PluginMethod
    public void focus(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (camera == null || previewView == null) { call.resolve(); return; }
            boolean lock = Boolean.TRUE.equals(call.getBoolean("lock", false));
            aeLock = false;
            applyInterop();
            MeteringPoint point = previewView.getMeteringPointFactory().createPoint(
                    call.getFloat("x", 0.5f) * previewView.getWidth(), call.getFloat("y", 0.5f) * previewView.getHeight());
            FocusMeteringAction.Builder b = new FocusMeteringAction.Builder(point);
            if (lock) b.disableAutoCancel(); else b.setAutoCancelDuration(4, TimeUnit.SECONDS);
            ListenableFuture<?> done = camera.getCameraControl().startFocusAndMetering(b.build());
            if (lock) done.addListener(() -> { aeLock = true; applyInterop(); }, ContextCompat.getMainExecutor(getContext()));
            call.resolve();
        });
    }

    @PluginMethod
    public void unlockFocus(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (camera != null) { aeLock = false; applyInterop(); camera.getCameraControl().cancelFocusAndMetering(); }
            call.resolve();
        });
    }

    /* ---------- photo ---------- */

    @PluginMethod
    public void capture(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            ImageCapture current = imageCapture;
            if (current == null) { call.reject("Photo is not available right now"); return; }
            if (Boolean.TRUE.equals(call.getBoolean("sound", true))) sound.play(MediaActionSound.SHUTTER_CLICK);
            final long when = System.currentTimeMillis();
            final boolean mirrored = front && Boolean.TRUE.equals(call.getBoolean("mirror", false));
            current.takePicture(worker, new ImageCapture.OnImageCapturedCallback() {
                @Override
                public void onCaptureSuccess(@NonNull ImageProxy image) {
                    byte[] data;
                    int degrees = image.getImageInfo().getRotationDegrees();
                    try {
                        ByteBuffer buf = image.getPlanes()[0].getBuffer();
                        data = new byte[buf.remaining()];
                        buf.get(data);
                    } finally {
                        image.close();
                    }
                    try {
                        Uri uri = process(call, data, degrees, mirrored, when);
                        JSObject o = new JSObject();
                        o.put("uri", uri.toString());
                        call.resolve(o);
                    } catch (OutOfMemoryError e) {
                        call.reject("Not enough memory to process this photo");
                    } catch (Exception e) {
                        call.reject("Photo was not saved: " + e.getMessage());
                    }
                }

                @Override
                public void onError(@NonNull ImageCaptureException e) {
                    call.reject("Capture failed: " + e.getMessage());
                }
            });
        });
    }

    private Uri process(PluginCall call, byte[] data, int degrees, boolean mirrored, long when) throws Exception {
        boolean keepDate = Boolean.TRUE.equals(call.getBoolean("keepDate", true));
        boolean random = !keepDate || Boolean.TRUE.equals(call.getBoolean("randomName", false));
        float[] filter = matrix(call.getArray("filter"));
        double target = call.getDouble("ratio", 0.0);
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(data, 0, data.length, bounds);
        double have = (double) Math.max(bounds.outWidth, bounds.outHeight) / Math.max(1, Math.min(bounds.outWidth, bounds.outHeight));
        double want = target > 0 ? Math.max(target, 1 / target) : have;
        boolean crop = Math.abs(have - want) > 0.015;
        boolean reencode = filter != null || mirrored || crop || Boolean.TRUE.equals(call.getBoolean("reencode", false));
        int orientationTag = degrees == 90 ? 6 : degrees == 180 ? 3 : degrees == 270 ? 8 : 1;
        if (reencode) {
            Bitmap src = BitmapFactory.decodeByteArray(data, 0, data.length);
            if (src == null) throw new IllegalStateException("The camera sent an unreadable image");
            int w = src.getWidth(), h = src.getHeight();
            int cw = w, ch = h;
            if (crop) {
                int longSide = Math.max(w, h), shortSide = Math.min(w, h);
                if (have > want) longSide = (int) Math.round(shortSide * want);
                else shortSide = (int) Math.round(longSide / want);
                cw = w >= h ? longSide : shortSide;
                ch = w >= h ? shortSide : longSide;
            }
            Matrix m = new Matrix();
            m.postTranslate(-cw / 2f, -ch / 2f);
            m.postRotate(degrees);
            if (mirrored) m.postScale(-1, 1);
            boolean turned = degrees % 180 != 0;
            int ow = turned ? ch : cw, oh = turned ? cw : ch;
            m.postTranslate(ow / 2f, oh / 2f);
            Bitmap out = Bitmap.createBitmap(ow, oh, Bitmap.Config.ARGB_8888, false,
                    src.getColorSpace() != null ? src.getColorSpace() : android.graphics.ColorSpace.get(android.graphics.ColorSpace.Named.SRGB));
            Paint paint = new Paint(Paint.FILTER_BITMAP_FLAG);
            if (filter != null) paint.setColorFilter(new ColorMatrixColorFilter(new ColorMatrix(filter)));
            Matrix draw = new Matrix();
            draw.postTranslate(-(w - cw) / 2f, -(h - ch) / 2f);
            draw.postConcat(m);
            new Canvas(out).drawBitmap(src, draw, paint);
            src.recycle();
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            out.compress(Bitmap.CompressFormat.JPEG, Math.max(80, Math.min(100, call.getInt("jpegQuality", 95))), bytes);
            out.recycle();
            data = bytes.toByteArray();
            orientationTag = 1;
        }
        String date = keepDate ? new SimpleDateFormat("yyyy:MM:dd HH:mm:ss", Locale.US).format(new Date(when)) : null;
        byte[] clean = JpegScrubber.scrub(data, orientationTag, date);
        return MediaStorage.savePhoto(getContext(), clean, MediaStorage.name(false, random, when),
                MediaStorage.folder(call.getString("folder")));
    }

    /* ---------- video ---------- */

    private void recEvent(String state, String message, String uri, long seconds) {
        JSObject o = new JSObject();
        o.put("state", state);
        if (message != null) o.put("message", message);
        if (uri != null) o.put("uri", uri);
        o.put("seconds", seconds);
        notifyListeners("rec", o);
    }

    @PluginMethod
    public void startRecording(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (videoCapture == null) { call.reject("Video is not ready"); return; }
            if (recording != null) { call.reject("Already recording"); return; }
            final long when = System.currentTimeMillis();
            final boolean keepDate = Boolean.TRUE.equals(call.getBoolean("keepDate", true));
            final boolean random = !keepDate || Boolean.TRUE.equals(call.getBoolean("randomName", false));
            final String folder = MediaStorage.folder(call.getString("folder"));
            final File raw = new File(workDir(), "rec_" + when + ".mp4");
            try {
                videoCapture.setTargetRotation(rotation);
                PendingRecording pending = videoCapture.getOutput()
                        .prepareRecording(getContext(), new FileOutputOptions.Builder(raw).build());
                if (Boolean.TRUE.equals(call.getBoolean("audio", true))
                        && ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO)
                        == PackageManager.PERMISSION_GRANTED) {
                    pending = pending.withAudioEnabled();
                }
                if (Boolean.TRUE.equals(call.getBoolean("sound", true))) sound.play(MediaActionSound.START_VIDEO_RECORDING);
                recording = pending.start(ContextCompat.getMainExecutor(getContext()), event -> {
                    long seconds = TimeUnit.NANOSECONDS.toSeconds(event.getRecordingStats().getRecordedDurationNanos());
                    if (event instanceof VideoRecordEvent.Status) recEvent("status", null, null, seconds);
                    if (event instanceof VideoRecordEvent.Finalize) {
                        VideoRecordEvent.Finalize end = (VideoRecordEvent.Finalize) event;
                        recording = null;
                        recEvent("saving", null, null, seconds);
                        worker.execute(() -> finishVideo(raw, when, keepDate, random, folder, end.getError(), seconds));
                    }
                });
                call.resolve();
            } catch (Exception e) {
                call.reject("Recording failed: " + e.getMessage());
            }
        });
    }

    /** The unsanitised file only ever exists in private cache and is deleted here. */
    private void finishVideo(File raw, long when, boolean keepDate, boolean random, String folder, int error, long seconds) {
        try {
            if (!raw.exists() || raw.length() == 0) throw new IllegalStateException("nothing was recorded (code " + error + ")");
            try (RandomAccessFile f = new RandomAccessFile(raw, "rw")) {
                Mp4Scrubber.scrub(f.getChannel(), keepDate);
            }
            Uri uri = MediaStorage.saveVideo(getContext(), raw, MediaStorage.name(true, random, when), folder);
            recEvent("done", null, uri.toString(), seconds);
        } catch (Exception e) {
            recEvent("error", "Video was not saved: " + e.getMessage(), null, seconds);
        } finally {
            if (raw.exists() && !raw.delete()) raw.deleteOnExit();
        }
    }

    @PluginMethod
    public void controlRecording(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            String action = call.getString("action", "");
            if (recording != null) {
                if (action.equals("pause")) recording.pause();
                else if (action.equals("resume")) recording.resume();
                else if (action.equals("mute")) recording.mute(true);
                else if (action.equals("unmute")) recording.mute(false);
                else if (action.equals("stop")) {
                    recording.stop();
                    sound.play(MediaActionSound.STOP_VIDEO_RECORDING);
                }
            }
            call.resolve();
        });
    }

    /* ---------- window ---------- */

    @PluginMethod
    public void setWindow(PluginCall call) {
        captureKeys = Boolean.TRUE.equals(call.getBoolean("captureKeys", false));
        getActivity().runOnUiThread(() -> {
            android.view.Window w = getActivity().getWindow();
            if (Boolean.TRUE.equals(call.getBoolean("keepAwake", false))) w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else w.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            WindowManager.LayoutParams lp = w.getAttributes();
            lp.screenBrightness = Boolean.TRUE.equals(call.getBoolean("maxBrightness", false)) ? 1f : -1f;
            w.setAttributes(lp);
            call.resolve();
        });
    }

    @PluginMethod
    public void exitApp(PluginCall call) {
        call.resolve();
        getActivity().finish();
    }

    /* ---------- gallery ---------- */

    private interface Job { void run(JSObject out) throws Exception; }

    private void background(PluginCall call, Job job) {
        new Thread(() -> {
            try {
                JSObject out = new JSObject();
                job.run(out);
                call.resolve(out);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Something went wrong");
            } catch (OutOfMemoryError e) {
                call.reject("Not enough memory");
            }
        }).start();
    }

    /** Only this app's own media entries may be touched. */
    private Uri mediaUri(PluginCall call) {
        Uri u = Uri.parse(call.getString("uri", ""));
        if (!"content".equals(u.getScheme()) || !"media".equals(u.getAuthority())) {
            throw new IllegalArgumentException("Unknown file");
        }
        return u;
    }

    @PluginMethod
    public void list(PluginCall call) { background(call, o -> o.put("items", MediaStorage.list(getContext()))); }

    @PluginMethod
    public void thumbnail(PluginCall call) { background(call, o -> o.put("data", MediaStorage.thumbnail(getContext(), mediaUri(call)))); }

    @PluginMethod
    public void view(PluginCall call) { background(call, o -> o.put("data", MediaStorage.view(getContext(), mediaUri(call)))); }

    @PluginMethod
    public void inspect(PluginCall call) {
        background(call, o -> o.put("tags", MediaStorage.inspect(getContext(), mediaUri(call),
                Boolean.TRUE.equals(call.getBoolean("video", false)))));
    }

    @PluginMethod
    public void remove(PluginCall call) {
        background(call, o -> {
            if (getContext().getContentResolver().delete(mediaUri(call), null, null) < 1) {
                throw new IllegalStateException("Could not delete this file");
            }
        });
    }

    @PluginMethod
    public void play(PluginCall call) {
        try {
            Intent i = new Intent(getContext(), PlayerActivity.class);
            i.setData(mediaUri(call));
            getActivity().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public void share(PluginCall call) {
        try {
            Uri u = mediaUri(call);
            Intent i = new Intent(Intent.ACTION_SEND);
            i.setType(Boolean.TRUE.equals(call.getBoolean("video", false)) ? "video/mp4" : "image/jpeg");
            i.putExtra(Intent.EXTRA_STREAM, u);
            i.setClipData(android.content.ClipData.newRawUri("", u));
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(Intent.createChooser(i, "Share"));
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }
}
`,

'MediaStorage.java': String.raw`package com.axolotl.cam;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.net.Uri;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Size;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.channels.FileChannel;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

/** Saving, listing and inspecting the files this app created. No storage permission needed. */
final class MediaStorage {
    private MediaStorage() {}

    static String folder(String raw) {
        String f = raw == null ? "" : raw.replaceAll("[^A-Za-z0-9 _-]", "").trim();
        return f.isEmpty() ? "AxolotlCam" : f;
    }

    static String name(boolean video, boolean random, long when) {
        String ext = video ? ".mp4" : ".jpg";
        if (random) return UUID.randomUUID().toString() + ext;
        String stamp = new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date(when));
        return (video ? "VID_" : "IMG_") + stamp + ext;
    }

    private interface Writer { void write(OutputStream out) throws IOException; }

    private static Uri insert(Context c, boolean video, String name, String folder, Writer writer) throws IOException {
        ContentResolver r = c.getContentResolver();
        ContentValues v = new ContentValues();
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        v.put(MediaStore.MediaColumns.MIME_TYPE, video ? "video/mp4" : "image/jpeg");
        v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DCIM + "/" + folder);
        v.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri base = video ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                : MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        Uri uri = r.insert(base, v);
        if (uri == null) throw new IOException("Android refused to create the file");
        try {
            try (OutputStream out = r.openOutputStream(uri)) {
                if (out == null) throw new IOException("Cannot open the new file");
                writer.write(out);
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            r.update(uri, done, null, null);
        } catch (IOException | RuntimeException e) {
            r.delete(uri, null, null);
            throw e;
        }
        return uri;
    }

    static Uri savePhoto(Context c, byte[] clean, String name, String folder) throws IOException {
        return insert(c, false, name, folder, out -> out.write(clean));
    }

    static Uri saveVideo(Context c, File cleaned, String name, String folder) throws IOException {
        return insert(c, true, name, folder, out -> {
            try (InputStream in = new FileInputStream(cleaned)) {
                byte[] buf = new byte[1 << 16];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            }
        });
    }

    private static final class Item {
        Uri uri; String name; long added; boolean video;
    }

    static JSArray list(Context c) {
        List<Item> items = new ArrayList<>();
        for (boolean video : new boolean[]{false, true}) {
            Uri base = video ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                    : MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
            String[] cols = {MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.DATE_ADDED};
            try (Cursor q = c.getContentResolver().query(base, cols, MediaStore.MediaColumns.OWNER_PACKAGE_NAME + "=?",
                    new String[]{c.getPackageName()}, MediaStore.MediaColumns.DATE_ADDED + " DESC")) {
                while (q != null && q.moveToNext()) {
                    Item i = new Item();
                    i.uri = ContentUris.withAppendedId(base, q.getLong(0));
                    i.name = q.getString(1);
                    i.added = q.getLong(2);
                    i.video = video;
                    items.add(i);
                }
            }
        }
        items.sort((a, b) -> Long.compare(b.added, a.added));
        JSArray out = new JSArray();
        for (Item i : items) {
            JSObject o = new JSObject();
            o.put("uri", i.uri.toString());
            o.put("name", i.name);
            o.put("video", i.video);
            out.put(o);
        }
        return out;
    }

    private static String dataUrl(Bitmap b, int quality) {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        b.compress(Bitmap.CompressFormat.JPEG, quality, o);
        return "data:image/jpeg;base64," + Base64.encodeToString(o.toByteArray(), Base64.NO_WRAP);
    }

    static String thumbnail(Context c, Uri uri) throws IOException {
        Bitmap b = c.getContentResolver().loadThumbnail(uri, new Size(360, 360), null);
        return dataUrl(b, 80);
    }

    static byte[] readAll(Context c, Uri uri) throws IOException {
        try (InputStream in = c.getContentResolver().openInputStream(uri)) {
            if (in == null) throw new IOException("File is missing");
            ByteArrayOutputStream o = new ByteArrayOutputStream();
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
            return o.toByteArray();
        }
    }

    /** A screen sized, upright copy for the viewer. */
    static String view(Context c, Uri uri) throws IOException {
        byte[] data = readAll(c, uri);
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(data, 0, data.length, o);
        int sample = 1;
        while (Math.max(o.outWidth, o.outHeight) / sample > 2400) sample *= 2;
        o.inJustDecodeBounds = false;
        o.inSampleSize = sample;
        Bitmap b = BitmapFactory.decodeByteArray(data, 0, data.length, o);
        if (b == null) throw new IOException("Cannot read this photo");
        int orientation = 1;
        for (JpegScrubber.Tag t : JpegScrubber.inspect(data)) {
            if (t.group.equals("Image") && t.id == 0x0112) {
                try { orientation = Integer.parseInt(t.value); } catch (NumberFormatException ignored) { orientation = 1; }
            }
        }
        Matrix m = new Matrix();
        if (orientation == 3) m.postRotate(180);
        else if (orientation == 6) m.postRotate(90);
        else if (orientation == 8) m.postRotate(270);
        if (!m.isIdentity()) b = Bitmap.createBitmap(b, 0, 0, b.getWidth(), b.getHeight(), m, true);
        return dataUrl(b, 90);
    }

    static JSArray inspect(Context c, Uri uri, boolean video) throws IOException {
        List<JpegScrubber.Tag> tags;
        if (video) {
            try (ParcelFileDescriptor pfd = c.getContentResolver().openFileDescriptor(uri, "r")) {
                if (pfd == null) throw new IOException("File is missing");
                try (FileInputStream in = new FileInputStream(pfd.getFileDescriptor()); FileChannel ch = in.getChannel()) {
                    tags = Mp4Scrubber.inspect(ch);
                }
            }
        } else tags = JpegScrubber.inspect(readAll(c, uri));
        JSArray out = new JSArray();
        for (JpegScrubber.Tag t : tags) {
            JSObject o = new JSObject();
            o.put("group", t.group);
            o.put("name", t.name);
            o.put("value", t.value);
            o.put("allowed", t.allowed);
            out.put(o);
        }
        return out;
    }
}
`,

'JpegScrubber.java': String.raw`package com.axolotl.cam;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * Rebuilds a JPEG from an allowlist: image coding segments, ICC colour profile,
 * Adobe colour transform marker, and a brand new EXIF block holding only
 * orientation, colour space and (optionally) date/time. Everything else is dropped,
 * including anything appended after the end of the image.
 */
public final class JpegScrubber {
    private JpegScrubber() {}

    private static final class Seg {
        int marker; int start; int end; int dataStart; int dataLen;
    }

    private static final class Parsed {
        final List<Seg> segs = new ArrayList<>();
        int end;
    }

    private static int u8(byte[] b, int i) { return b[i] & 0xFF; }

    private static boolean startsWith(byte[] b, int off, int len, String s) {
        byte[] p = s.getBytes(StandardCharsets.ISO_8859_1);
        if (len < p.length) return false;
        for (int i = 0; i < p.length; i++) if (b[off + i] != p[i]) return false;
        return true;
    }

    private static Parsed parse(byte[] in) throws IOException {
        if (in.length < 4 || u8(in, 0) != 0xFF || u8(in, 1) != 0xD8) throw new IOException("Not a JPEG");
        Parsed out = new Parsed();
        int p = 2;
        while (p < in.length) {
            if (u8(in, p) != 0xFF) throw new IOException("Damaged JPEG at byte " + p);
            while (p + 1 < in.length && u8(in, p + 1) == 0xFF) p++;
            if (p + 1 >= in.length) break;
            int marker = u8(in, p + 1);
            if (marker == 0xD9) { out.end = p + 2; return out; }
            Seg s = new Seg();
            s.marker = marker;
            s.start = p;
            if (marker == 0x01 || (marker >= 0xD0 && marker <= 0xD8)) {
                p += 2;
                s.end = p; s.dataStart = p; s.dataLen = 0;
                out.segs.add(s);
                continue;
            }
            if (p + 4 > in.length) break;
            int len = (u8(in, p + 2) << 8) | u8(in, p + 3);
            if (len < 2 || p + 2 + len > in.length) throw new IOException("Bad segment length");
            s.dataStart = p + 4;
            s.dataLen = len - 2;
            p += 2 + len;
            if (marker == 0xDA) {
                while (p + 1 < in.length) {
                    if (u8(in, p) == 0xFF) {
                        int n = u8(in, p + 1);
                        if (n != 0x00 && n != 0xFF && !(n >= 0xD0 && n <= 0xD7)) break;
                    }
                    p++;
                }
            }
            s.end = p;
            out.segs.add(s);
        }
        throw new IOException("JPEG has no end marker");
    }

    private static boolean allowed(byte[] in, Seg s) {
        int m = s.marker;
        if (m >= 0xC0 && m <= 0xCF && m != 0xC8) return true;
        if (m >= 0xDA && m <= 0xDF) return true;
        if (m >= 0xD0 && m <= 0xD7) return true;
        if (m == 0xE2) return startsWith(in, s.dataStart, s.dataLen, "ICC_PROFILE\0");
        if (m == 0xEE) return s.dataLen == 12 && startsWith(in, s.dataStart, s.dataLen, "Adobe");
        return false;
    }

    /**
     * @param orientation EXIF orientation 1 to 8
     * @param date "yyyy:MM:dd HH:mm:ss", or null to store no date at all
     */
    public static byte[] scrub(byte[] in, int orientation, String date) throws IOException {
        Parsed parsed = parse(in);
        int colorSpace = 1;
        for (Seg s : parsed.segs) {
            if (s.marker == 0xE1 && startsWith(in, s.dataStart, s.dataLen, "Exif\0\0")) {
                for (Tag t : readTiff(in, s.dataStart + 6, s.dataLen - 6)) {
                    if (t.id == 0xA001 && (t.value.equals("1") || t.value.equals("65535"))) {
                        colorSpace = Integer.parseInt(t.value);
                    }
                }
            }
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream(in.length);
        out.write(0xFF); out.write(0xD8);
        byte[] exif = buildExif(orientation, date, colorSpace);
        out.write(0xFF); out.write(0xE1);
        int len = exif.length + 2;
        out.write(len >> 8); out.write(len & 0xFF);
        out.write(exif, 0, exif.length);
        for (Seg s : parsed.segs) if (allowed(in, s)) out.write(in, s.start, s.end - s.start);
        out.write(0xFF); out.write(0xD9);
        return out.toByteArray();
    }

    private static void put16(ByteArrayOutputStream o, int v) { o.write((v >> 8) & 0xFF); o.write(v & 0xFF); }
    private static void put32(ByteArrayOutputStream o, int v) { put16(o, v >>> 16); put16(o, v & 0xFFFF); }

    private static void entry(ByteArrayOutputStream o, int tag, int type, int count, int value) {
        put16(o, tag); put16(o, type); put32(o, count);
        if (type == 3) { put16(o, value); put16(o, 0); } else put32(o, value);
    }

    private static byte[] buildExif(int orientation, String date, int colorSpace) throws IOException {
        if (orientation < 1 || orientation > 8) orientation = 1;
        byte[] d = null;
        if (date != null) {
            if (!date.matches("\\d{4}:\\d{2}:\\d{2} \\d{2}:\\d{2}:\\d{2}")) throw new IOException("Bad date");
            d = (date + "\0").getBytes(StandardCharsets.US_ASCII);
        }
        int n0 = d != null ? 3 : 2;
        int n1 = d != null ? 3 : 1;
        int ifd0End = 8 + 2 + n0 * 12 + 4;
        int date0 = ifd0End;
        int exifIfd = ifd0End + (d != null ? 20 : 0);
        int exifEnd = exifIfd + 2 + n1 * 12 + 4;
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        byte[] head = "Exif\0\0MM".getBytes(StandardCharsets.US_ASCII);
        o.write(head, 0, head.length);
        put16(o, 42); put32(o, 8);
        put16(o, n0);
        entry(o, 0x0112, 3, 1, orientation);
        if (d != null) entry(o, 0x0132, 2, 20, date0);
        entry(o, 0x8769, 4, 1, exifIfd);
        put32(o, 0);
        if (d != null) o.write(d, 0, 20);
        put16(o, n1);
        if (d != null) {
            entry(o, 0x9003, 2, 20, exifEnd);
            entry(o, 0x9004, 2, 20, exifEnd + 20);
        }
        entry(o, 0xA001, 3, 1, colorSpace);
        put32(o, 0);
        if (d != null) { o.write(d, 0, 20); o.write(d, 0, 20); }
        return o.toByteArray();
    }

    /* ---------- reading, for the inspector ---------- */

    public static final class Tag {
        public final String group; public final int id; public final String name; public final String value; public final boolean allowed;
        Tag(String group, int id, String name, String value, boolean allowed) {
            this.group = group; this.id = id; this.name = name; this.value = value; this.allowed = allowed;
        }
    }

    private static final int[] TYPE_SIZE = {0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8};

    private static long num(byte[] b, int off, int n, boolean le) {
        long v = 0;
        for (int i = 0; i < n; i++) v |= (long) u8(b, off + i) << (8 * (le ? i : n - 1 - i));
        return v;
    }

    private static String tagName(String group, int id) {
        if (group.equals("GPS")) return "GPS tag " + id;
        switch (id) {
            case 0x010F: return "Make";
            case 0x0110: return "Model";
            case 0x0112: return "Orientation";
            case 0x0131: return "Software";
            case 0x0132: return "DateTime";
            case 0x829A: return "ExposureTime";
            case 0x829D: return "FNumber";
            case 0x8827: return "ISO";
            case 0x8769: return "Exif block pointer";
            case 0x8825: return "GPS block pointer";
            case 0x9003: return "DateTimeOriginal";
            case 0x9004: return "DateTimeDigitized";
            case 0x920A: return "FocalLength";
            case 0x927C: return "MakerNote";
            case 0xA001: return "ColorSpace";
            case 0xA431: return "BodySerialNumber";
            case 0xA434: return "LensModel";
            case 0x0201: return "Thumbnail offset";
            case 0x0202: return "Thumbnail length";
            default: return String.format("Tag 0x%04X", id);
        }
    }

    private static boolean tagAllowed(String group, int id) {
        if (group.equals("Image")) return id == 0x0112 || id == 0x0132 || id == 0x8769;
        if (group.equals("Exif")) return id == 0x9003 || id == 0x9004 || id == 0xA001;
        return false;
    }

    private static List<Tag> readTiff(byte[] b, int base, int len) {
        List<Tag> tags = new ArrayList<>();
        if (len < 8) return tags;
        boolean le = b[base] == 'I';
        int ifd0 = (int) num(b, base + 4, 4, le);
        int next = readIfd(b, base, len, ifd0, le, "Image", tags, 0);
        if (next != 0) readIfd(b, base, len, next, le, "Thumbnail", tags, 0);
        return tags;
    }

    private static int readIfd(byte[] b, int base, int len, int off, boolean le, String group, List<Tag> tags, int depth) {
        if (depth > 3 || off < 8 || off > len - 2) return 0;
        int n = (int) num(b, base + off, 2, le);
        for (int i = 0; i < n; i++) {
            int e = off + 2 + i * 12;
            if (e + 12 > len) return 0;
            int id = (int) num(b, base + e, 2, le);
            int type = (int) num(b, base + e + 2, 2, le);
            long count = num(b, base + e + 4, 4, le);
            if (type < 1 || type > 12) continue;
            long bytes = count * TYPE_SIZE[type];
            long at = bytes <= 4 ? e + 8 : num(b, base + e + 8, 4, le);
            String value;
            if (at < 0 || bytes < 0 || at + bytes > len) value = "(unreadable)";
            else if (type == 2) value = new String(b, base + (int) at, (int) bytes, StandardCharsets.UTF_8).replace("\0", "").trim();
            else if ((type == 3 || type == 4) && count == 1) value = Long.toString(num(b, base + (int) at, TYPE_SIZE[type], le));
            else if ((type == 5 || type == 10) && count >= 1 && count <= 4) {
                StringBuilder sb = new StringBuilder();
                for (int k = 0; k < count; k++) {
                    int q = base + (int) at + k * 8;
                    if (k > 0) sb.append(", ");
                    sb.append(num(b, q, 4, le)).append('/').append(num(b, q + 4, 4, le));
                }
                value = sb.toString();
            } else value = "(" + bytes + " bytes)";
            tags.add(new Tag(group, id, tagName(group, id), value, tagAllowed(group, id)));
            if ((id == 0x8769 || id == 0x8825) && type == 4) {
                readIfd(b, base, len, (int) num(b, base + e + 8, 4, le), le, id == 0x8825 ? "GPS" : "Exif", tags, depth + 1);
            }
        }
        int after = off + 2 + n * 12;
        return after + 4 <= len ? (int) num(b, base + after, 4, le) : 0;
    }

    /** Lists every metadata item actually present in the file. */
    public static List<Tag> inspect(byte[] in) throws IOException {
        Parsed parsed = parse(in);
        List<Tag> out = new ArrayList<>();
        for (Seg s : parsed.segs) {
            int m = s.marker;
            if (m == 0xE1 && startsWith(in, s.dataStart, s.dataLen, "Exif\0\0")) {
                out.addAll(readTiff(in, s.dataStart + 6, s.dataLen - 6));
            } else if (m == 0xE2 && allowed(in, s)) {
                out.add(new Tag("Colour", m, "ICC colour profile", s.dataLen + " bytes", true));
            } else if (m == 0xEE && allowed(in, s)) {
                out.add(new Tag("Colour", m, "Adobe colour transform", s.dataLen + " bytes", true));
            } else if ((m >= 0xE0 && m <= 0xEF) || m == 0xFE) {
                String id = new String(in, s.dataStart, Math.min(28, s.dataLen), StandardCharsets.ISO_8859_1).replaceAll("[^ -~]", " ").trim();
                String name = m == 0xFE ? "Comment" : String.format("APP%d block", m - 0xE0);
                out.add(new Tag("Extra", m, name, id + " (" + s.dataLen + " bytes)", false));
            }
        }
        if (parsed.end < in.length) {
            out.add(new Tag("Extra", 0, "Data hidden after image", (in.length - parsed.end) + " bytes", false));
        }
        return out;
    }
}
`,

'Mp4Scrubber.java': String.raw`package com.axolotl.cam;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;

/**
 * Cleans an MP4 in place. Any box not on the allowlist is renamed to "free" and
 * zero filled, so sample offsets never move and no re-encoding is needed.
 */
public final class Mp4Scrubber {
    private Mp4Scrubber() {}

    private static final Map<String, Set<String>> ALLOWED = new HashMap<>();
    private static void allow(String parent, String... kids) { ALLOWED.put(parent, new HashSet<>(Arrays.asList(kids))); }
    static {
        allow("", "ftyp", "moov", "mdat");
        allow("moov", "mvhd", "trak");
        allow("trak", "tkhd", "edts", "mdia", "tref");
        allow("edts", "elst");
        allow("mdia", "mdhd", "hdlr", "minf");
        allow("minf", "vmhd", "smhd", "dinf", "stbl");
        allow("dinf", "dref");
        allow("stbl", "stsd", "stts", "stss", "stsc", "stsz", "stz2", "stco", "co64", "ctts", "sgpd", "sbgp", "cslg", "sdtp");
    }

    private static final class Box {
        long start; long size; int header; String type;
        long body() { return start + header; }
        long end() { return start + size; }
    }

    private static ByteBuffer read(FileChannel ch, long pos, int len) throws IOException {
        ByteBuffer b = ByteBuffer.allocate(len);
        while (b.hasRemaining()) {
            if (ch.read(b, pos + b.position()) < 0) throw new IOException("Unexpected end of video");
        }
        b.flip();
        return b;
    }

    private static void write(FileChannel ch, long pos, byte[] data) throws IOException {
        ByteBuffer b = ByteBuffer.wrap(data);
        while (b.hasRemaining()) ch.write(b, pos + b.position());
    }

    private static void zero(FileChannel ch, long pos, long len) throws IOException {
        byte[] chunk = new byte[(int) Math.min(65536, Math.max(0, len))];
        while (len > 0) {
            int n = (int) Math.min(chunk.length, len);
            write(ch, pos, n == chunk.length ? chunk : new byte[n]);
            pos += n; len -= n;
        }
    }

    private static String fourcc(int v) {
        byte[] b = {(byte) (v >>> 24), (byte) (v >>> 16), (byte) (v >>> 8), (byte) v};
        return new String(b, StandardCharsets.ISO_8859_1);
    }

    private static List<Box> boxes(FileChannel ch, long from, long to) throws IOException {
        List<Box> out = new ArrayList<>();
        long p = from;
        while (p + 8 <= to) {
            ByteBuffer h = read(ch, p, 8);
            Box b = new Box();
            b.start = p;
            b.size = h.getInt() & 0xFFFFFFFFL;
            b.type = fourcc(h.getInt());
            b.header = 8;
            if (b.size == 1) {
                if (p + 16 > to) throw new IOException("Damaged video box");
                b.size = read(ch, p + 8, 8).getLong();
                b.header = 16;
            } else if (b.size == 0) b.size = to - p;
            if (b.size < b.header || b.size > to - p) throw new IOException("Damaged video box " + b.type);
            out.add(b);
            p = b.end();
        }
        return out;
    }

    private static Box child(FileChannel ch, Box parent, String type) throws IOException {
        if (parent == null) return null;
        for (Box b : boxes(ch, parent.body(), parent.end())) if (b.type.equals(type)) return b;
        return null;
    }

    private static String handler(FileChannel ch, Box trak) throws IOException {
        Box h = child(ch, child(ch, trak, "mdia"), "hdlr");
        if (h == null || h.size - h.header < 12) return "";
        return fourcc(read(ch, h.body() + 8, 4).getInt());
    }

    private static void wipe(FileChannel ch, Box b) throws IOException {
        write(ch, b.start + 4, "free".getBytes(StandardCharsets.US_ASCII));
        zero(ch, b.body(), b.size - b.header);
    }

    /** Erase the sample data of a track that is about to be removed. */
    private static void wipeSamples(FileChannel ch, Box trak) throws IOException {
        Box stbl = child(ch, child(ch, child(ch, trak, "mdia"), "minf"), "stbl");
        Box stsz = child(ch, stbl, "stsz");
        Box stsc = child(ch, stbl, "stsc");
        Box offs = child(ch, stbl, "stco");
        boolean wide = false;
        if (offs == null) { offs = child(ch, stbl, "co64"); wide = true; }
        if (stsz == null || stsc == null || offs == null) throw new IOException("Cannot safely remove a data track");
        ByteBuffer z = read(ch, stsz.body(), (int) (stsz.size - stsz.header));
        ByteBuffer c = read(ch, stsc.body(), (int) (stsc.size - stsc.header));
        ByteBuffer o = read(ch, offs.body(), (int) (offs.size - offs.header));
        int fixed = z.getInt(4);
        int samples = z.getInt(8);
        int runs = c.getInt(4);
        int chunks = o.getInt(4);
        int sample = 0, run = 0;
        for (int chunk = 1; chunk <= chunks && sample < samples; chunk++) {
            while (run + 1 < runs && c.getInt(8 + (run + 1) * 12) <= chunk) run++;
            int per = c.getInt(8 + run * 12 + 4);
            long at = wide ? o.getLong(8 + (chunk - 1) * 8) : o.getInt(8 + (chunk - 1) * 4) & 0xFFFFFFFFL;
            long len = 0;
            for (int i = 0; i < per && sample < samples; i++, sample++) len += fixed != 0 ? fixed : z.getInt(12 + sample * 4);
            if (at < 0 || len < 0 || at + len > ch.size()) throw new IOException("Bad data track");
            zero(ch, at, len);
        }
    }

    public static void scrub(FileChannel ch, boolean keepDate) throws IOException {
        List<Box> top = boxes(ch, 0, ch.size());
        boolean moov = false;
        for (Box b : top) {
            if (b.type.equals("moof")) throw new IOException("Fragmented video is not supported");
            if (b.type.equals("moov")) moov = true;
        }
        if (!moov) throw new IOException("Video is incomplete");
        walk(ch, "", 0, ch.size(), keepDate, "");
        ch.force(true);
    }

    private static void walk(FileChannel ch, String parent, long from, long to, boolean keepDate, String track) throws IOException {
        for (Box b : boxes(ch, from, to)) {
            if (!ALLOWED.get(parent).contains(b.type)) { wipe(ch, b); continue; }
            String kind = track;
            if (b.type.equals("trak")) {
                kind = handler(ch, b);
                if (!kind.equals("vide") && !kind.equals("soun")) { wipeSamples(ch, b); wipe(ch, b); continue; }
            }
            long bodyLen = b.size - b.header;
            if (!keepDate && (b.type.equals("mvhd") || b.type.equals("tkhd") || b.type.equals("mdhd"))) {
                int version = read(ch, b.body(), 1).get() & 0xFF;
                zero(ch, b.body() + 4, version == 1 ? 16 : 8);
            }
            if (b.type.equals("hdlr") && bodyLen > 12) {
                zero(ch, b.body() + 4, 4);
                zero(ch, b.body() + 12, bodyLen - 12);
            }
            if (b.type.equals("stsd") && bodyLen > 8) cleanSampleEntries(ch, b, track);
            if (ALLOWED.containsKey(b.type)) walk(ch, b.type, b.body(), b.end(), keepDate, kind);
        }
    }

    private static void cleanSampleEntries(FileChannel ch, Box stsd, String track) throws IOException {
        for (Box e : boxes(ch, stsd.body() + 8, stsd.end())) {
            if (e.size >= 24) zero(ch, e.start + 20, 4); /* vendor code */
            if (track.equals("vide") && e.size >= 86) {
                zero(ch, e.start + 50, 32); /* encoder name */
                for (Box k : boxes(ch, e.start + 86, e.end())) {
                    if (k.type.equals("uuid") || k.type.equals("udta") || k.type.equals("meta")) wipe(ch, k);
                }
            }
        }
    }

    /* ---------- reading, for the inspector ---------- */

    public static List<JpegScrubber.Tag> inspect(FileChannel ch) throws IOException {
        List<JpegScrubber.Tag> out = new ArrayList<>();
        scan(ch, "", 0, ch.size(), "", out);
        return out;
    }

    private static void scan(FileChannel ch, String parent, long from, long to, String track, List<JpegScrubber.Tag> out) throws IOException {
        for (Box b : boxes(ch, from, to)) {
            long bodyLen = b.size - b.header;
            if (b.type.equals("free")) {
                if (!isBlank(ch, b.body(), bodyLen)) out.add(new JpegScrubber.Tag("Extra", 0, "Unused space with data", bodyLen + " bytes", false));
                continue;
            }
            if (!ALLOWED.get(parent).contains(b.type)) {
                int n = (int) Math.min(160, bodyLen);
                String text = new String(read(ch, b.body(), n).array(), StandardCharsets.ISO_8859_1).replaceAll("[^ -~]+", " ").trim();
                out.add(new JpegScrubber.Tag("Extra", 0, "Box \"" + b.type + "\"", text + " (" + bodyLen + " bytes)", false));
                continue;
            }
            String kind = track;
            if (b.type.equals("trak")) {
                kind = handler(ch, b);
                if (!kind.equals("vide") && !kind.equals("soun")) {
                    out.add(new JpegScrubber.Tag("Extra", 0, "Data track", kind, false));
                    continue;
                }
            }
            if (b.type.equals("mvhd")) {
                ByteBuffer m = read(ch, b.body(), (int) Math.min(bodyLen, 20));
                boolean v1 = m.get(0) == 1;
                long created = v1 ? m.getLong(4) : m.getInt(4) & 0xFFFFFFFFL;
                out.add(new JpegScrubber.Tag("Video", 0, "creation_time", time(created), true));
                long modified = v1 ? m.getLong(12) : m.getInt(8) & 0xFFFFFFFFL;
                out.add(new JpegScrubber.Tag("Video", 0, "modification_time", time(modified), true));
            }
            if (b.type.equals("tkhd") && track.equals("vide")) {
                int version = read(ch, b.body(), 1).get() & 0xFF;
                ByteBuffer m = read(ch, b.body() + (version == 1 ? 52 : 40), 16);
                int a = m.getInt(0), c = m.getInt(4);
                String rot = a > 0 ? "0" : a < 0 ? "180" : c > 0 ? "90" : "270";
                out.add(new JpegScrubber.Tag("Video", 0, "Rotation", rot + " degrees", true));
            }
            if (b.type.equals("stsd") && bodyLen > 16) {
                for (Box e : boxes(ch, b.body() + 8, b.end())) {
                    out.add(new JpegScrubber.Tag("Video", 0, track.equals("vide") ? "Video codec" : "Audio codec", e.type, true));
                    if (track.equals("vide") && e.size >= 86) {
                        if (!isBlank(ch, e.start + 50, 32)) out.add(new JpegScrubber.Tag("Extra", 0, "Encoder name", "present", false));
                        for (Box k : boxes(ch, e.start + 86, e.end())) {
                            if (k.type.equals("uuid") || k.type.equals("udta") || k.type.equals("meta")) {
                                out.add(new JpegScrubber.Tag("Extra", 0, "Box \"" + k.type + "\"", "inside codec entry", false));
                            }
                        }
                    }
                }
            }
            if (ALLOWED.containsKey(b.type)) scan(ch, b.type, b.body(), b.end(), kind, out);
        }
    }

    private static boolean isBlank(FileChannel ch, long pos, long len) throws IOException {
        while (len > 0) {
            int n = (int) Math.min(65536, len);
            for (byte x : read(ch, pos, n).array()) if (x != 0) return false;
            pos += n; len -= n;
        }
        return true;
    }

    private static String time(long secondsSince1904) {
        if (secondsSince1904 == 0) return "none";
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss 'UTC'", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(new Date((secondsSince1904 - 2082844800L) * 1000L));
    }
}
`,

'PlayerActivity.java': String.raw`package com.axolotl.cam;

import android.app.Activity;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.FrameLayout;
import android.widget.MediaController;
import android.widget.VideoView;

/** Plays the app's own videos without leaving the app. */
public class PlayerActivity extends Activity {
    private VideoView video;
    private int position = 0;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Uri uri = getIntent().getData();
        if (uri == null) { finish(); return; }
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        video = new VideoView(this);
        root.addView(video, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT, Gravity.CENTER));
        setContentView(root);
        MediaController controls = new MediaController(this);
        controls.setAnchorView(video);
        video.setMediaController(controls);
        video.setOnPreparedListener(p -> controls.show());
        video.setVideoURI(uri);
        video.start();
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (video != null) { position = video.getCurrentPosition(); video.pause(); }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (video != null && position > 0) video.seekTo(position);
    }
}
`,

};

const ICON_FALLBACK = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">
  <path android:strokeColor="#FF7AA8" android:strokeWidth="5" android:strokeLineCap="round" android:pathData="M36,48L24,40M35,55L22,55M36,62L25,70M72,48L84,40M73,55L86,55M72,62L83,70"/>
  <path android:fillColor="#FFB3CB" android:pathData="M54,34c14,0 22,9 22,21s-9,20 -22,20s-22,-8 -22,-20s8,-21 22,-21z"/>
  <path android:fillColor="#1A0B12" android:pathData="M44,49a3.5,3.5 0,1 0,0.1 0zM64,49a3.5,3.5 0,1 0,0.1 0z"/>
  <path android:strokeColor="#1A0B12" android:strokeWidth="2.5" android:strokeLineCap="round" android:pathData="M47,64q7,6 14,0"/>
</vector>
`;

function save(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) && readFileSync(path, 'utf8') === content) return;
  writeFileSync(path, content);
}

function block(text, start, end, body) {
  const from = text.indexOf(start);
  if (from >= 0) {
    const to = text.indexOf(end, from);
    if (to < 0) throw new Error(`Found "${start}" without "${end}". Delete the android folder and run npm run android:add.`);
    text = text.slice(0, from) + text.slice(to + end.length).replace(/^\r?\n/, '');
  }
  return { text, wrapped: `${start}\n${body}\n${end}\n` };
}

export function patchManifest(xml) {
  if (!xml.includes('xmlns:tools=')) xml = xml.replace('<manifest', '<manifest xmlns:tools="http://schemas.android.com/tools"');

  const perms = block(xml, '    <!-- axolotl:permissions -->', '    <!-- /axolotl:permissions -->', [
    '    <uses-permission android:name="android.permission.CAMERA" />',
    '    <uses-permission android:name="android.permission.RECORD_AUDIO" />',
    ...['INTERNET', 'ACCESS_NETWORK_STATE', 'ACCESS_WIFI_STATE', 'ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'ACCESS_MEDIA_LOCATION']
      .map((p) => `    <uses-permission android:name="android.permission.${p}" tools:node="remove" />`),
    '    <uses-feature android:name="android.hardware.camera.any" android:required="true" />',
  ].join('\n'));
  xml = perms.text.replace(/[ \t]*<uses-permission(?![^>]*tools:node)[^>]*\/>\s*?\n/g, '');
  xml = xml.replace('</manifest>', perms.wrapped + '</manifest>');

  const app = block(xml, '        <!-- axolotl:app -->', '        <!-- /axolotl:app -->', [
    '        <meta-data android:name="android.webkit.WebView.MetricsOptOut" android:value="true" />',
    '        <meta-data android:name="android.webkit.WebView.EnableSafeBrowsing" android:value="false" />',
    '        <activity android:name=".PlayerActivity" android:exported="false" android:configChanges="orientation|screenSize|screenLayout|smallestScreenSize" android:theme="@android:style/Theme.Black.NoTitleBar.Fullscreen" />',
  ].join('\n'));
  xml = app.text.replace(/[ \t]*<\/application>/, () => app.wrapped + '    </application>');

  xml = xml
    .replace(/android:allowBackup="[^"]*"/, 'android:allowBackup="false"')
    .replace(/android:icon="[^"]*"/, 'android:icon="@mipmap/ax_launcher"')
    .replace(/android:roundIcon="[^"]*"/, 'android:roundIcon="@mipmap/ax_launcher"');
  if (!xml.includes('android:largeHeap')) xml = xml.replace('<application', '<application android:largeHeap="true"');
  if (!xml.includes('android:screenOrientation')) xml = xml.replace(/(<activity\b)([^>]*android:name="\.MainActivity")/, '$1 android:screenOrientation="portrait"$2');
  return xml;
}

export function patchGradle(gradle) {
  const deps = ['camera-core', 'camera-camera2', 'camera-lifecycle', 'camera-video', 'camera-view']
    .map((a) => `    implementation "androidx.camera:${a}:${CAMERAX}"`);
  deps.push('    implementation "androidx.annotation:annotation-experimental:1.4.1"');
  deps.push('    implementation "com.google.zxing:core:3.5.3"');
  const b = block(gradle, '// axolotl:dependencies', '// /axolotl:dependencies', `dependencies {\n${deps.join('\n')}\n}`);
  return b.text.replace(/\n*$/, '\n\n') + b.wrapped;
}

function icons(main) {
  const res = join(main, 'res');
  const png = join(root, 'www', 'small-icon.png');
  const usePng = existsSync(png) && readFileSync(png).subarray(1, 4).toString() === 'PNG';
  const copy = join(res, 'drawable-nodpi', 'ax_small_icon.png');
  if (usePng) {
    mkdirSync(dirname(copy), { recursive: true });
    copyFileSync(png, copy);
    save(join(res, 'drawable', 'ax_icon_fg.xml'), `<?xml version="1.0" encoding="utf-8"?>
<inset xmlns:android="http://schemas.android.com/apk/res/android" android:drawable="@drawable/ax_small_icon" android:inset="17%" />
`);
  } else {
    rmSync(copy, { force: true });
    save(join(res, 'drawable', 'ax_icon_fg.xml'), ICON_FALLBACK);
    if (existsSync(png)) console.warn('www/small-icon.png is not a real PNG, using the built-in icon.');
  }
  save(join(res, 'values', 'ax_colors.xml'), '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ax_icon_bg">#000000</color>\n</resources>\n');
  save(join(res, 'mipmap-anydpi-v26', 'ax_launcher.xml'), `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ax_icon_bg" />
    <foreground android:drawable="@drawable/ax_icon_fg" />
</adaptive-icon>
`);
  // Replace Capacitor's default splash pictures with plain black.
  for (const dir of readdirSync(res)) if (dir.startsWith('drawable')) rmSync(join(res, dir, 'splash.png'), { force: true });
  save(join(res, 'drawable', 'splash.xml'), `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android"><solid android:color="#000000" /></shape>
`);
}

function main() {
  const app = join(root, 'android', 'app');
  const src = join(app, 'src', 'main');
  const manifest = join(src, 'AndroidManifest.xml');
  if (!existsSync(manifest)) {
    console.error('No Android project yet. Run: npm run android:add');
    process.exit(1);
  }
  const javaDir = join(src, 'java', ...appId.split('.'));
  for (const [name, code] of Object.entries(JAVA)) save(join(javaDir, name), code.replace(/com\.axolotl\.cam/g, appId));
  save(manifest, patchManifest(readFileSync(manifest, 'utf8')));
  const gradle = join(app, 'build.gradle');
  save(gradle, patchGradle(readFileSync(gradle, 'utf8')));
  const vars = join(root, 'android', 'variables.gradle');
  save(vars, readFileSync(vars, 'utf8').replace(/minSdkVersion\s*=\s*\d+/, 'minSdkVersion = 29'));
  icons(src);
  console.log('Android patches applied.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
