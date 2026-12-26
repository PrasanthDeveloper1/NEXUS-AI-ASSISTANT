# scripts/generate-stealth-core.ps1
# Generates a high-resolution 512x512 transparent RGBA cutout of the 3D Obsidian-Gold Stealth Core (Model #6)
# for NEXUS's live desktop avatar engine (companion/renderer/stealth-core.png).

param(
    [string]$SourceImage = 'C:\Users\p1917\.gemini\antigravity\brain\fdd0fcd7-bbfc-4318-8aab-6bb9d0e6dac2\nexus_gold_3d_6_10_1794941345860.jpg'
)

$csharp = @"
using System;
using System.IO;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;

public class StealthCoreExtractor
{
    static float Clamp(float v, float lo, float hi)
    {
        return v < lo ? lo : (v > hi ? hi : v);
    }

    static float SmoothStep(float e0, float e1, float x)
    {
        float t = Clamp((x - e0) / (e1 - e0), 0f, 1f);
        return t * t * (3f - 2f * t);
    }

    public static void Extract(string srcPath, string outPath)
    {
        using (Bitmap src = new Bitmap(srcPath))
        {
            // Model #6 center and radius in 1376x768 studio render
            int cx = 235;
            int cy = 175;
            int radius = 149;
            int cropSize = radius * 2 + 8;
            int half = cropSize / 2;

            using (Bitmap cutout = new Bitmap(cropSize, cropSize, PixelFormat.Format32bppArgb))
            {
                BitmapData sData = src.LockBits(new Rectangle(0, 0, src.Width, src.Height), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
                BitmapData dData = cutout.LockBits(new Rectangle(0, 0, cropSize, cropSize), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);

                int sStride = sData.Stride;
                int dStride = dData.Stride;
                byte[] sBuf = new byte[sStride * src.Height];
                byte[] dBuf = new byte[dStride * cropSize];
                System.Runtime.InteropServices.Marshal.Copy(sData.Scan0, sBuf, 0, sBuf.Length);
                src.UnlockBits(sData);

                for (int dy = 0; dy < cropSize; dy++)
                {
                    int sy = cy - half + dy;
                    if (sy < 0 || sy >= src.Height) continue;
                    for (int dx = 0; dx < cropSize; dx++)
                    {
                        int sx = cx - half + dx;
                        if (sx < 0 || sx >= src.Width) continue;

                        float rx = dx - half;
                        float ry = dy - half;
                        float dist = (float)Math.Sqrt(rx * rx + ry * ry);
                        float rn = dist / (float)radius;

                        // Pure razor-smooth circular anti-aliased cutout (zero jagged bites, zero pedestal)
                        float alpha = 1.0f - SmoothStep(0.972f, 0.996f, rn);
                        if (alpha <= 0.001f) continue;

                        int sIdx = sy * sStride + sx * 3;
                        byte b = sBuf[sIdx];
                        byte g = sBuf[sIdx + 1];
                        byte r = sBuf[sIdx + 2];

                        int dIdx = dy * dStride + dx * 4;
                        dBuf[dIdx] = b;
                        dBuf[dIdx + 1] = g;
                        dBuf[dIdx + 2] = r;
                        dBuf[dIdx + 3] = (byte)(Clamp(alpha, 0f, 1f) * 255f);
                    }
                }

                System.Runtime.InteropServices.Marshal.Copy(dBuf, 0, dData.Scan0, dBuf.Length);
                cutout.UnlockBits(dData);

                // Upscale cleanly to crisp 512x512 supersampled canvas
                using (Bitmap final512 = new Bitmap(512, 512, PixelFormat.Format32bppArgb))
                using (Graphics gr = Graphics.FromImage(final512))
                {
                    gr.Clear(Color.Transparent);
                    gr.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    gr.SmoothingMode = SmoothingMode.HighQuality;
                    gr.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    gr.CompositingQuality = CompositingQuality.HighQuality;
                    gr.DrawImage(cutout, new Rectangle(12, 12, 488, 488));
                    final512.Save(outPath, ImageFormat.Png);
                }
            }
        }
        Console.WriteLine("[stealth-core] Saved 512x512 RGBA sprite: " + outPath);
    }
}
"@

Add-Type -TypeDefinition $csharp -ReferencedAssemblies System.Drawing

$rootDir = Resolve-Path (Join-Path $PSScriptRoot "..")
$outPng = Join-Path $rootDir "companion\renderer\stealth-core.png"
[StealthCoreExtractor]::Extract($SourceImage, $outPng)
