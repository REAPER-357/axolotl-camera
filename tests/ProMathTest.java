import com.axolotl.cam.ProMath;

public class ProMathTest {
    static void check(boolean ok, String what) { if (!ok) throw new AssertionError(what); }
    public static void main(String[] args) {
        double[] d65 = ProMath.whitePoint(6504);
        check(Math.abs(d65[0] - 0.97) < 0.04 && Math.abs(d65[2] - 1.10) < 0.08, "6500K white point");
        double[][] id = {{1, 0, 0}, {0, 1, 0}, {0, 0, 1}};
        /* XYZ to linear sRGB, standing in for a sensor calibration */
        double[][] cm = {{3.2406, -1.5372, -0.4986}, {-0.9689, 1.8758, 0.0415}, {0.0557, -0.2040, 1.0570}};
        float[] warm = ProMath.gains(3000, cm, id, 2856, cm, id, 6504);
        float[] cool = ProMath.gains(8000, cm, id, 2856, cm, id, 6504);
        check(warm[2] / warm[0] > cool[2] / cool[0], "warm light needs more blue gain");
        for (float g : warm) check(g >= 0.999f, "gains never below one");
        byte[] px = new byte[8 * 4 * 4];
        for (int y = 0; y < 4; y++) for (int x = 4; x < 8; x++) for (int c = 0; c < 3; c++) px[(y * 8 + x) * 4 + c] = (byte) 255;
        int[][] h = ProMath.histogram(px, 8, 4, 32);
        check(h[3][0] == 4 && h[3][63] == 4, "histogram split");
        int[] p = ProMath.peaking(px, 8, 4, 32, 44);
        check(p[3] != 0 && p[1] == 0 && p[5] == 0, "peaking marks only the edge");
        System.out.println("Pro mode maths checks passed.");
    }
}
