import com.axolotl.cam.JpegScrubber;
import com.axolotl.cam.Mp4Scrubber;
import java.awt.image.BufferedImage;
import java.io.*;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import javax.imageio.ImageIO;

public class ScrubberTest {
    static int checks = 0;
    static void check(boolean ok, String what) { checks++; if (!ok) throw new AssertionError(what); }
    static byte[] ascii(String s) { return s.getBytes(StandardCharsets.ISO_8859_1); }
    static byte[] cat(byte[]... parts) throws IOException {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        for (byte[] p : parts) o.write(p);
        return o.toByteArray();
    }
    static boolean contains(byte[] hay, String needle) { return new String(hay, StandardCharsets.ISO_8859_1).contains(needle); }
    static byte[] u32(long v) { return ByteBuffer.allocate(4).putInt((int) v).array(); }
    static byte[] box(String type, byte[]... body) throws IOException {
        byte[] b = cat(body);
        return cat(u32(8 + b.length), ascii(type), b);
    }
    static byte[] seg(int marker, String data) throws IOException {
        byte[] d = ascii(data);
        return cat(new byte[]{(byte) 0xFF, (byte) marker, (byte) ((d.length + 2) >> 8), (byte) (d.length + 2)}, d);
    }
    static byte[] dirtyExif() throws IOException {
        ByteBuffer b = ByteBuffer.allocate(160);
        b.put(ascii("MM")).putShort((short) 42).putInt(8);
        b.putShort((short) 3);
        b.putShort((short) 0x010F).putShort((short) 2).putInt(10).putInt(60);
        b.putShort((short) 0x0112).putShort((short) 3).putInt(1).putShort((short) 6).putShort((short) 0);
        b.putShort((short) 0x8825).putShort((short) 4).putInt(1).putInt(80);
        b.putInt(0);
        b.position(60); b.put(ascii("SECRETCAM\0"));
        b.position(80); b.putShort((short) 1);
        b.putShort((short) 1).putShort((short) 2).putInt(2).put(ascii("N\0\0\0"));
        b.putInt(0);
        return cat(ascii("Exif\0\0"), b.array());
    }

    static void jpeg() throws Exception {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        ImageIO.write(new BufferedImage(64, 48, BufferedImage.TYPE_INT_RGB), "jpg", o);
        byte[] plain = o.toByteArray();
        byte[] exif = seg(0xE1, new String(dirtyExif(), StandardCharsets.ISO_8859_1));
        byte[] dirty = cat(Arrays.copyOfRange(plain, 0, 2), exif,
            seg(0xE1, "http://ns.adobe.com/xap/1.0/\0<x>SECRETXMP</x>"), seg(0xED, "Photoshop 3.0\0SECRETIPTC"),
            seg(0xE2, "ICC_PROFILE\0\1\1colour"), seg(0xE2, "MPF\0SECRETMPF"), seg(0xFE, "SECRETCOMMENT"),
            Arrays.copyOfRange(plain, 2, plain.length), ascii("SECRETTRAILER"));
        check(JpegScrubber.inspect(dirty).stream().anyMatch(t -> !t.allowed), "inspector flags dirty file");
        byte[] clean = JpegScrubber.scrub(dirty, 6, "2026:11:30 10:11:12");
        check(!contains(clean, "SECRET"), "all secrets removed");
        check(contains(clean, "ICC_PROFILE"), "ICC kept");
        check(ImageIO.read(new ByteArrayInputStream(clean)).getWidth() == 64, "still decodes");
        Map<String, String> tags = new HashMap<>();
        for (JpegScrubber.Tag t : JpegScrubber.inspect(clean)) { check(t.allowed, "only allowed: " + t.name); tags.put(t.name, t.value); }
        check("6".equals(tags.get("Orientation")), "orientation");
        for (String n : new String[]{"DateTime", "DateTimeOriginal", "DateTimeDigitized"}) check("2026:11:30 10:11:12".equals(tags.get(n)), n);
        check("1".equals(tags.get("ColorSpace")), "colour space");
        byte[] noDate = JpegScrubber.scrub(dirty, 1, null);
        check(JpegScrubber.inspect(noDate).stream().noneMatch(t -> t.name.startsWith("DateTime")), "date stripped");
        check(!contains(noDate, "2026:"), "no date bytes");
        boolean threw = false;
        try { JpegScrubber.scrub(ascii("not a jpeg"), 1, null); } catch (IOException e) { threw = true; }
        check(threw, "rejects non JPEG");
    }

    static byte[] track(String handler, String codec, long offset, int size) throws IOException {
        byte[] hdlr = box("hdlr", u32(0), u32(0), ascii(handler), new byte[12], ascii("SECRETHANDLER\0"));
        byte[] entry = handler.equals("vide")
            ? box(codec, new byte[42], ascii("SECRETENCODER"), new byte[19], new byte[4], box("uuid", ascii("SECRETUUID")))
            : box(codec, new byte[28]);
        byte[] stbl = box("stbl", box("stsd", u32(0), u32(1), entry),
            box("stsz", u32(0), u32(size), u32(1)), box("stsc", u32(0), u32(1), u32(1), u32(1), u32(1)),
            box("stco", u32(0), u32(1), u32(offset)));
        byte[] tkhd = box("tkhd", u32(0), u32(3900000000L), u32(3900000000L), new byte[28], u32(0), u32(0x00010000), u32(0), u32(0xFFFF0000L), new byte[28]);
        return box("trak", tkhd, box("mdia", box("mdhd", u32(0), u32(3900000000L), u32(3900000000L), new byte[12]), hdlr, box("minf", stbl)),
            box("udta", ascii("SECRETTRAKUDTA")));
    }

    static void mp4() throws Exception {
        byte[] ftyp = box("ftyp", ascii("mp42"), u32(0), ascii("isom"));
        byte[] mdat = box("mdat", ascii("FRAMEDATA!"), ascii("SECRETSENSOR"));
        long frames = ftyp.length + 8, sensor = frames + 10;
        byte[] moov = box("moov",
            box("mvhd", u32(0), u32(3900000000L), u32(3900000000L), new byte[88]),
            box("udta", box("©xyz", ascii("SECRETGPS+43.6-079.3/"))),
            box("meta", ascii("com.android.model SECRETMODEL")),
            track("vide", "avc1", frames, 10), track("meta", "mett", sensor, 12));
        Path f = Files.createTempFile("ax", ".mp4");
        byte[] all = cat(ftyp, mdat, moov, box("uuid", ascii("SECRETTOP")));
        for (boolean keep : new boolean[]{true, false}) {
            Files.write(f, all);
            try (FileChannel ch = FileChannel.open(f, StandardOpenOption.READ, StandardOpenOption.WRITE)) {
                check(Mp4Scrubber.inspect(ch).stream().anyMatch(t -> !t.allowed), "dirty video flagged");
                Mp4Scrubber.scrub(ch, keep);
                boolean date = false, rotation = false;
                for (JpegScrubber.Tag t : Mp4Scrubber.inspect(ch)) {
                    check(t.allowed, "clean video: " + t.name + " " + t.value);
                    if (t.name.equals("creation_time")) { date = true; check(keep != t.value.equals("none"), "creation time " + t.value); }
                    if (t.name.equals("Rotation")) { rotation = true; check(t.value.equals("90 degrees"), t.value); }
                }
                check(date && rotation, "date and rotation present");
            }
            byte[] out = Files.readAllBytes(f);
            check(out.length == all.length, "offsets unchanged");
            check(!contains(out, "SECRET"), "video secrets removed");
            check(contains(out, "FRAMEDATA!"), "frames kept");
        }
        Files.delete(f);
    }

    public static void main(String[] args) throws Exception {
        jpeg();
        mp4();
        System.out.println("All " + checks + " scrubber checks passed.");
    }
}
