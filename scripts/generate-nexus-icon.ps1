# scripts/generate-nexus-icon.ps1
# Generates high-quality transparent PNG and ICO icons for NEXUS from uploaded Arc Reactor image

param(
    [string]$SourceImage = 'C:\Users\p1917\.gemini\antigravity\brain\fdd0fcd7-bbfc-4318-8aab-6bb9d0e6dac2\.user_uploaded\media_1794921232635_f352f3c4.jpg'
)

$csharpCode = @"
using System;
using System.IO;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Collections.Generic;

public class IconGenerator
{
    public static void Process(string srcPath, string outTrayPng, string outLogoPng, string outIco)
    {
        using (Bitmap src = new Bitmap(srcPath))
        {
            int w = src.Width;
            int h = src.Height;

            // Step 1: Lock bits for fast pixel access
            BitmapData data = src.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
            int stride = data.Stride;
            byte[] rawBytes = new byte[stride * h];
            System.Runtime.InteropServices.Marshal.Copy(data.Scan0, rawBytes, 0, rawBytes.Length);
            src.UnlockBits(data);

            // Step 2: Flood-fill from outer borders to identify exterior background
            bool[,] isBg = new bool[w, h];
            Queue<Point> queue = new Queue<Point>();

            for (int x = 0; x < w; x++)
            {
                queue.Enqueue(new Point(x, 0));
                queue.Enqueue(new Point(x, h - 1));
            }
            for (int y = 0; y < h; y++)
            {
                queue.Enqueue(new Point(0, y));
                queue.Enqueue(new Point(w - 1, y));
            }

            while (queue.Count > 0)
            {
                Point pt = queue.Dequeue();
                int px = pt.X;
                int py = pt.Y;

                if (px < 0 || px >= w || py < 0 || py >= h) continue;
                if (isBg[px, py]) continue;

                int idx = py * stride + px * 3;
                byte b = rawBytes[idx];
                byte g = rawBytes[idx + 1];
                byte r = rawBytes[idx + 2];

                // If dark exterior pixel
                if (r < 35 && g < 35 && b < 35)
                {
                    isBg[px, py] = true;
                    queue.Enqueue(new Point(px + 1, py));
                    queue.Enqueue(new Point(px - 1, py));
                    queue.Enqueue(new Point(px, py + 1));
                    queue.Enqueue(new Point(px, py - 1));
                }
            }

            // Step 3: Find bounding box of foreground (non-background)
            int minX = w, maxX = 0, minY = h, maxY = 0;
            for (int y = 0; y < h; y++)
            {
                for (int x = 0; x < w; x++)
                {
                    if (!isBg[x, y])
                    {
                        if (x < minX) minX = x;
                        if (x > maxX) maxX = x;
                        if (y < minY) minY = y;
                        if (y > maxY) maxY = y;
                    }
                }
            }

            int fgW = maxX - minX + 1;
            int fgH = maxY - minY + 1;
            Console.WriteLine("[icon] Foreground bounds: " + minX + "," + minY + " - " + maxX + "," + maxY + " (Size: " + fgW + "x" + fgH + ")");

            // Step 4: Create transparent foreground cutout
            using (Bitmap cutout = new Bitmap(fgW, fgH, PixelFormat.Format32bppArgb))
            {
                BitmapData cutData = cutout.LockBits(new Rectangle(0, 0, fgW, fgH), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
                int cutStride = cutData.Stride;
                byte[] cutBytes = new byte[cutStride * fgH];

                for (int cy = 0; cy < fgH; cy++)
                {
                    int sy = minY + cy;
                    for (int cx = 0; cx < fgW; cx++)
                    {
                        int sx = minX + cx;
                        int sIdx = sy * stride + sx * 3;
                        int dIdx = cy * cutStride + cx * 4;

                        if (isBg[sx, sy])
                        {
                            cutBytes[dIdx] = 0;
                            cutBytes[dIdx + 1] = 0;
                            cutBytes[dIdx + 2] = 0;
                            cutBytes[dIdx + 3] = 0; // Alpha 0
                        }
                        else
                        {
                            byte b = rawBytes[sIdx];
                            byte g = rawBytes[sIdx + 1];
                            byte r = rawBytes[sIdx + 2];

                            cutBytes[dIdx] = b;
                            cutBytes[dIdx + 1] = g;
                            cutBytes[dIdx + 2] = r;
                            cutBytes[dIdx + 3] = 255; // Full opacity
                        }
                    }
                }
                System.Runtime.InteropServices.Marshal.Copy(cutBytes, 0, cutData.Scan0, cutBytes.Length);
                cutout.UnlockBits(cutData);

                // Step 5: Render into 512x512 with proper padding and high quality scaling
                using (Bitmap icon512 = RenderSquare(cutout, 512, 24))
                {
                    icon512.Save(outTrayPng, ImageFormat.Png);
                    Console.WriteLine("[icon] Saved tray icon: " + outTrayPng);

                    // Logo 128x128
                    using (Bitmap logo128 = RenderSquare(cutout, 128, 6))
                    {
                        logo128.Save(outLogoPng, ImageFormat.Png);
                        Console.WriteLine("[icon] Saved logo: " + outLogoPng);
                    }

                    // Multi-layer ICO file
                    SaveIco(cutout, outIco, new int[] { 16, 24, 32, 48, 64, 128, 256 });
                    Console.WriteLine("[icon] Saved multi-resolution ICO: " + outIco);
                }
            }
        }
    }

    private static Bitmap RenderSquare(Bitmap src, int targetSize, int margin)
    {
        Bitmap target = new Bitmap(targetSize, targetSize, PixelFormat.Format32bppArgb);
        using (Graphics g = Graphics.FromImage(target))
        {
            g.Clear(Color.Transparent);
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.SmoothingMode = SmoothingMode.HighQuality;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.CompositingQuality = CompositingQuality.HighQuality;

            int availSize = targetSize - (margin * 2);
            float scale = Math.Min((float)availSize / src.Width, (float)availSize / src.Height);
            int drawW = (int)(src.Width * scale);
            int drawH = (int)(src.Height * scale);
            int posX = (targetSize - drawW) / 2;
            int posY = (targetSize - drawH) / 2;

            g.DrawImage(src, new Rectangle(posX, posY, drawW, drawH));
        }
        return target;
    }

    private static void SaveIco(Bitmap src, string icoPath, int[] sizes)
    {
        using (FileStream fs = new FileStream(icoPath, FileMode.Create))
        using (BinaryWriter bw = new BinaryWriter(fs))
        {
            // ICONDIR structure: 6 bytes
            bw.Write((short)0);      // Reserved must be 0
            bw.Write((short)1);      // Type 1 = ICO
            bw.Write((short)sizes.Length); // Image count

            int offset = 6 + (16 * sizes.Length);
            List<byte[]> pngBuffers = new List<byte[]>();

            foreach (int size in sizes)
            {
                using (Bitmap sized = RenderSquare(src, size, Math.Max(1, size / 20)))
                using (MemoryStream ms = new MemoryStream())
                {
                    sized.Save(ms, ImageFormat.Png);
                    byte[] pngBytes = ms.ToArray();
                    pngBuffers.Add(pngBytes);

                    // ICONDIRENTRY: 16 bytes
                    bw.Write((byte)(size >= 256 ? 0 : size)); // Width
                    bw.Write((byte)(size >= 256 ? 0 : size)); // Height
                    bw.Write((byte)0); // Color count
                    bw.Write((byte)0); // Reserved
                    bw.Write((short)1); // Color planes
                    bw.Write((short)32); // Bits per pixel
                    bw.Write((int)pngBytes.Length); // Size of image data
                    bw.Write((int)offset); // Offset to image data

                    offset += pngBytes.Length;
                }
            }

            foreach (byte[] buf in pngBuffers)
            {
                bw.Write(buf);
            }
        }
    }
}
"@

Add-Type -TypeDefinition $csharpCode -ReferencedAssemblies System.Drawing

$rootDir = Resolve-Path (Join-Path $PSScriptRoot "..")
$trayPng = Join-Path $rootDir "companion\tray-icon.png"
$logoPng = Join-Path $rootDir "companion\renderer\logo.png"
$icoPath = Join-Path $rootDir "resources\nexus.ico"

[IconGenerator]::Process($SourceImage, $trayPng, $logoPng, $icoPath)
Write-Host "[icon] All icons generated successfully!"
