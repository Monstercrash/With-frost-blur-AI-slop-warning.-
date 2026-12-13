// Copyright (C) 2024 - present, MissingCore
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Port of the "Atmosphere" effect from Atmo Engine (MIT, Saad Ullah Khan):
 * https://github.com/saad-khan-rind/nosatmosphereeffect
 *
 * The artwork blurs, then dissolves into a field of up to 16 soft color blobs
 * extracted from it (median cut), which travel along quadratic Bézier paths
 * to random resting spots. Defaults match Atmo Engine: 20% dim, no grain,
 * no glass, saturation & contrast of 1.
 *
 * Portions ported from Atmo Engine are under the following license:
 *
 * MIT License
 *
 * Copyright (c) 2025 Saad Ullah Khan
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import type { SkImage } from "@shopify/react-native-skia";
import {
  AlphaType,
  Canvas,
  ColorType,
  Fill,
  FilterMode,
  ImageShader,
  MipmapMode,
  Shader,
  Skia,
  TileMode,
  useImage,
} from "@shopify/react-native-skia";
import { useEffect, useMemo } from "react";
import { PixelRatio, StyleSheet, useWindowDimensions } from "react-native";
import {
  Easing,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

//#region Constants
const MaxBlobs = 16;
/** Atmo blurs the screen-sized wallpaper with a 200px separable tent filter. */
const TentRadiusPx = 200;
/** A tent filter of half-width `r` has a standard deviation of `r / √6`. */
const TentSigmaPx = TentRadiusPx / Math.sqrt(6);
/** The blurred texture is rendered at 1/4 of the screen's pixel size. */
const BlurredScale = 1 / 4;
/** Atmo samples the blurred wallpaper every 10 pixels for colors. */
const SampleStepPx = 10;
const DimLevel = 0.2;
/** Length of the blur → atmosphere transition. */
const TransitionMs = 1000;
//#endregion

//#region Shader
const AtmosphereEffect = Skia.RuntimeEffect.Make(`
uniform shader sharpImage;
uniform shader blurredImage;
uniform float2 resolution;
uniform float progress;
uniform float dimLevel;
uniform float blobCount;
uniform float4 blobColors[16];
uniform float4 blobStarts[16];
uniform float4 blobEnds[16];

// Atmo eases blob motion with \`1 - (1 - t)^3\` after the first 10%.
float physicsProgress() {
  float t = clamp((progress - 0.1) / 0.9, 0.0, 1.0);
  return 1.0 - pow(1.0 - t, 3.0);
}

half4 main(float2 fragCoord) {
  float aspectRatio = max(resolution.x / resolution.y, 0.001);
  float2 uv = fragCoord / resolution;
  uv.x *= aspectRatio;

  float motion = physicsProgress();
  float u = 1.0 - motion;

  float3 cloudSum = float3(0.0);
  float cloudWeight = 0.0;
  for (int i = 0; i < 16; i++) {
    if (float(i) >= blobCount) break;
    float2 position =
      u * u * blobStarts[i].xy + 2.0 * u * motion * blobStarts[i].zw +
      motion * motion * blobEnds[i].xy;
    float size = blobEnds[i].z + (blobEnds[i].w - blobEnds[i].z) * motion;
    position.x *= aspectRatio;
    float distanceToBlob = length(uv - position);
    float weight = size / (pow(distanceToBlob, 2.0) + 0.05);
    cloudSum += blobColors[i].rgb * weight;
    cloudWeight += weight;
  }
  float3 muddyBackground = cloudWeight > 0.0 ? cloudSum / cloudWeight : float3(0.0);

  float blurPhase = smoothstep(0.0, 0.2, progress);
  float cloudMorph = smoothstep(0.18, 0.5, progress);
  float3 sharp = sharpImage.eval(fragCoord).rgb;
  float3 frosted = blurredImage.eval(fragCoord).rgb;
  float3 finalColor = mix(sharp, frosted, blurPhase);
  if (progress > 0.18) {
    finalColor = mix(finalColor, muddyBackground, cloudMorph);
  }

  float blobOpacity = smoothstep(0.15, 0.3, progress);
  if (blobOpacity > 0.01) {
    for (int i = 0; i < 16; i++) {
      if (float(i) >= blobCount) break;
      float2 position =
        u * u * blobStarts[i].xy + 2.0 * u * motion * blobStarts[i].zw +
        motion * motion * blobEnds[i].xy;
      float size = blobEnds[i].z + (blobEnds[i].w - blobEnds[i].z) * motion;
      position.x *= aspectRatio;
      float distanceToBlob = length(uv - position);
      float alpha = (1.0 - smoothstep(0.0, size, distanceToBlob)) * blobOpacity;
      if (alpha > 0.0) {
        finalColor = mix(finalColor, blobColors[i].rgb, alpha);
      }
    }
  }

  finalColor = mix(finalColor, float3(0.0), clamp(dimLevel, 0.0, 1.0) * progress);
  return half4(half3(finalColor), 1.0);
}
`);
//#endregion

//#region Color Extraction
type ColorPoint = { r: number; g: number; b: number; x: number; y: number };
type Cluster = ColorPoint & { count: number };
type Blob = {
  color: [number, number, number];
  startX: number;
  startY: number;
  p1x: number;
  p1y: number;
  endX: number;
  endY: number;
  startSize: number;
  endSize: number;
};

/** Port of Atmo's `medianCut()`. */
function medianCut(points: ColorPoint[], targetBuckets: number) {
  const buckets: ColorPoint[][] = [points];
  while (buckets.length < targetBuckets) {
    let largest: ColorPoint[] | null = null;
    let largestRange = 0;
    let channel: "r" | "g" | "b" = "r";
    for (const bucket of buckets) {
      if (bucket.length <= 1) continue;
      const range = (key: "r" | "g" | "b") => {
        let min = 255;
        let max = 0;
        for (const p of bucket) {
          if (p[key] < min) min = p[key];
          if (p[key] > max) max = p[key];
        }
        return max - min;
      };
      const rRange = range("r");
      const gRange = range("g");
      const bRange = range("b");
      const maxRange = Math.max(rRange, gRange, bRange);
      if (maxRange > largestRange) {
        largestRange = maxRange;
        largest = bucket;
        channel = maxRange === rRange ? "r" : maxRange === gRange ? "g" : "b";
      }
    }
    if (largest === null) break;
    const sorted = [...largest].sort((a, b) => a[channel] - b[channel]);
    const median = Math.floor(sorted.length / 2);
    buckets.splice(buckets.indexOf(largest), 1);
    buckets.push(sorted.slice(0, median), sorted.slice(median));
  }
  return buckets;
}

/** Port of Atmo's `extractColorsFromBlurred()` + `initBaseBlobs()`. */
function createBlobs(pixels: Uint8Array, width: number, height: number) {
  const samples: ColorPoint[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      samples.push({ r: pixels[i]!, g: pixels[i + 1]!, b: pixels[i + 2]!, x, y });
    }
  }

  const clusters: Cluster[] = [];
  for (const bucket of medianCut(samples, MaxBlobs)) {
    if (bucket.length === 0) continue;
    let r = 0, g = 0, b = 0, x = 0, y = 0; // prettier-ignore
    for (const p of bucket) {
      r += p.r;
      g += p.g;
      b += p.b;
      x += p.x;
      y += p.y;
    }
    const n = bucket.length;
    clusters.push({
      r: Math.floor(r / n),
      g: Math.floor(g / n),
      b: Math.floor(b / n),
      // Atmo uses pixel coordinates divided by the bitmap's size.
      x: x / n / width,
      y: y / n / height,
      count: 1,
    });
  }

  // Merge clusters that are close in both color and position.
  const merged: Cluster[] = [];
  const processed = new Array<boolean>(clusters.length).fill(false);
  for (let i = 0; i < clusters.length; i++) {
    if (processed[i]) continue;
    const main = clusters[i]!;
    processed[i] = true;
    for (let j = i + 1; j < clusters.length; j++) {
      if (processed[j]) continue;
      const other = clusters[j]!;
      const colorDist =
        Math.hypot(main.r - other.r, main.g - other.g) +
        Math.abs(main.b - other.b);
      const spatialDist = Math.hypot(main.x - other.x, main.y - other.y);
      if (colorDist < 90 && spatialDist < 0.25) {
        const total = main.count + other.count;
        main.x = (main.x * main.count + other.x * other.count) / total;
        main.y = (main.y * main.count + other.y * other.count) / total;
        main.r = Math.floor((main.r * main.count + other.r * other.count) / total); // prettier-ignore
        main.g = Math.floor((main.g * main.count + other.g * other.count) / total); // prettier-ignore
        main.b = Math.floor((main.b * main.count + other.b * other.count) / total); // prettier-ignore
        main.count = total;
        processed[j] = true;
      }
    }
    merged.push(main);
  }

  // Port of Atmo's `reRollTargets()`.
  return merged.map<Blob>((cluster) => {
    const massScale = Math.min(1.4, 1 + cluster.count * 0.05);
    const endX = 0.05 + Math.random() * 0.9;
    const endY = 0.05 + Math.random() * 0.9;
    const midX = (cluster.x + endX) / 2;
    const midY = (cluster.y + endY) / 2;
    const baseSize = 0.12 + Math.random() * 0.08;
    return {
      color: [cluster.r / 255, cluster.g / 255, cluster.b / 255],
      startX: cluster.x,
      startY: cluster.y,
      p1x: midX + (Math.random() - 0.5) * 0.5,
      p1y: midY + (Math.random() - 0.5) * 0.5,
      endX,
      endY,
      startSize: 0.05,
      endSize: baseSize * massScale,
    };
  });
}
//#endregion

//#region Offscreen Rendering
/** Source rect of `image` that fills `width × height` like `object-fit: cover`. */
function coverRect(image: SkImage, width: number, height: number) {
  const iw = image.width();
  const ih = image.height();
  const scale = Math.max(width / iw, height / ih);
  const srcW = width / scale;
  const srcH = height / scale;
  return Skia.XYWHRect((iw - srcW) / 2, (ih - srcH) / 2, srcW, srcH);
}

function prepareAtmosphere(image: SkImage, width: number, height: number) {
  const density = PixelRatio.get();
  const screenW = width * density;
  const screenH = height * density;

  // 1. Blurred artwork (cropped to the screen like Atmo's wallpaper).
  const blurW = Math.max(1, Math.round(screenW * BlurredScale));
  const blurH = Math.max(1, Math.round(screenH * BlurredScale));
  const blurSurface = Skia.Surface.MakeOffscreen(blurW, blurH);
  if (!blurSurface) return null;
  const blurPaint = Skia.Paint();
  const sigma = TentSigmaPx * BlurredScale;
  blurPaint.setImageFilter(
    Skia.ImageFilter.MakeBlur(sigma, sigma, TileMode.Clamp, null),
  );
  blurSurface
    .getCanvas()
    .drawImageRect(
      image,
      coverRect(image, blurW, blurH),
      Skia.XYWHRect(0, 0, blurW, blurH),
      blurPaint,
    );
  blurSurface.flush();
  const blurred = blurSurface.makeImageSnapshot().makeNonTextureImage();
  if (!blurred) return null;

  // 2. Sample the blurred artwork on Atmo's 10px grid.
  const sampleW = Math.max(1, Math.round(screenW / SampleStepPx));
  const sampleH = Math.max(1, Math.round(screenH / SampleStepPx));
  const sampleSurface = Skia.Surface.MakeOffscreen(sampleW, sampleH);
  if (!sampleSurface) return null;
  sampleSurface
    .getCanvas()
    .drawImageRectOptions(
      blurred,
      Skia.XYWHRect(0, 0, blurW, blurH),
      Skia.XYWHRect(0, 0, sampleW, sampleH),
      FilterMode.Linear,
      MipmapMode.None,
    );
  sampleSurface.flush();
  const pixels = sampleSurface
    .makeImageSnapshot()
    .makeNonTextureImage()
    ?.readPixels(0, 0, {
      width: sampleW,
      height: sampleH,
      colorType: ColorType.RGBA_8888,
      alphaType: AlphaType.Unpremul,
    });
  if (!(pixels instanceof Uint8Array)) return null;

  // 3. Blobs → flat uniform arrays.
  const blobs = createBlobs(pixels, sampleW, sampleH).slice(0, MaxBlobs);
  const blobColors = new Array<number>(MaxBlobs * 4).fill(0);
  const blobStarts = new Array<number>(MaxBlobs * 4).fill(0);
  const blobEnds = new Array<number>(MaxBlobs * 4).fill(0);
  blobs.forEach((blob, i) => {
    blobColors.splice(i * 4, 4, ...blob.color, 1);
    blobStarts.splice(i * 4, 4, blob.startX, blob.startY, blob.p1x, blob.p1y);
    blobEnds.splice(i * 4, 4, blob.endX, blob.endY, blob.startSize, blob.endSize); // prettier-ignore
  });

  return {
    blurred,
    uniforms: { blobCount: blobs.length, blobColors, blobStarts, blobEnds },
  };
}
//#endregion

/** Full-screen Atmosphere background for `uri`, played once per image. */
export function AtmosphereCanvas({ uri }: { uri: string }) {
  const { width, height } = useWindowDimensions();
  const image = useImage(uri);
  const atmosphere = useMemo(
    () => (image ? prepareAtmosphere(image, width, height) : null),
    [image, width, height],
  );

  const progress = useSharedValue(0);
  useEffect(() => {
    if (!atmosphere) return;
    progress.set(0);
    progress.set(
      withTiming(1, { duration: TransitionMs, easing: Easing.linear }),
    );
  }, [atmosphere, progress]);

  const staticUniforms = atmosphere?.uniforms;
  const uniforms = useDerivedValue(() => ({
    resolution: [width, height],
    progress: progress.get(),
    dimLevel: DimLevel,
    blobCount: staticUniforms?.blobCount ?? 0,
    blobColors: staticUniforms?.blobColors ?? EmptyBlobArray,
    blobStarts: staticUniforms?.blobStarts ?? EmptyBlobArray,
    blobEnds: staticUniforms?.blobEnds ?? EmptyBlobArray,
  }));

  if (!AtmosphereEffect || !image || !atmosphere) return null;
  const rect = { x: 0, y: 0, width, height };
  return (
    <Canvas pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Fill>
        <Shader source={AtmosphereEffect} uniforms={uniforms}>
          <ImageShader image={image} fit="cover" rect={rect} />
          <ImageShader image={atmosphere.blurred} fit="fill" rect={rect} />
        </Shader>
      </Fill>
    </Canvas>
  );
}

const EmptyBlobArray = new Array<number>(MaxBlobs * 4).fill(0);
