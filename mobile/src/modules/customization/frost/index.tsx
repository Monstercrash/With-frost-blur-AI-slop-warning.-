// Copyright (C) 2024 - present, MissingCore
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Nothing OS-style "frosted glass" surface (dark mode), modeled on the
 * heads-up notification glass drawn by NothingBlurShortcuts:
 *  1. 26dp blur of the content behind the surface.
 *  2. Lucent tint: `system_neutral1_900` @ alpha 0x62 (Android 12+),
 *     otherwise `#18181B` @ alpha 0x5A.
 *  3. Top specular sheen (smoothstep over the top 30%, peak 0.055) and
 *     per-pixel micro-grain (±0.036 white / ±0.030 dark).
 *  4. ~1.05dp directional specular border (white, alpha 0x64 → 0x20 → 0x36
 *     at stops 0 / 0.48 / 1, top-left → bottom-right).
 */

import { BlurTargetView, BlurView } from "expo-blur";
import { LinearGradient } from "expo-linear-gradient";
import type { ComponentRef } from "react";
import { createContext, use, useId, useRef, useState } from "react";
import type { LayoutChangeEvent } from "react-native";
import {
  Image,
  PixelRatio,
  Platform,
  PlatformColor,
  StyleSheet,
  View,
} from "react-native";
import Svg, {
  Defs,
  Rect,
  Stop,
  LinearGradient as SvgGradient,
} from "react-native-svg";

//#region Blur Target
type BlurTargetRef = React.RefObject<ComponentRef<typeof View> | null>;

const FrostTargetContext = createContext<BlurTargetRef | null>(null);

/**
 * Shares the blur target with `<FrostBackdrop />`s. Must wrap both the
 * `<FrostTarget />` and the frosted surfaces (which are its siblings).
 */
export function FrostProvider({ children }: { children: React.ReactNode }) {
  const targetRef = useRef<ComponentRef<typeof View>>(null);
  return <FrostTargetContext value={targetRef}>{children}</FrostTargetContext>;
}

/** Wraps the content that frosted surfaces rendered outside of it will blur. */
export function FrostTarget({ children }: { children: React.ReactNode }) {
  const targetRef = use(FrostTargetContext);
  return (
    <BlurTargetView ref={targetRef ?? undefined} style={styles.fill}>
      {children}
    </BlurTargetView>
  );
}
//#endregion

//#region Constants
/** Blur radius in dp (`Math.round(26.0f * density)` px in the reference). */
const BlurRadiusDp = 26;
/**
 * `expo-blur` ties its tint overlay alpha to `intensity`. With the "dark"
 * tint, an intensity of `0.5` yields an overlay alpha of `0`, so the only
 * tint is ours. On Android 12+ the real blur radius (px) is
 * `intensity / blurReductionFactor * 4`, so we pick the reduction factor
 * that gives exactly `BlurRadiusDp`.
 */
const BlurIntensity = 0.5;
const BlurScaleFactor = 4;

const SupportsSystemColors =
  Platform.OS === "android" && (Platform.Version as number) >= 31;
const TintColor = SupportsSystemColors
  ? PlatformColor("@android:color/system_neutral1_900")
  : "#18181B";
const TintOpacity = SupportsSystemColors ? 0x62 / 255 : 0x5a / 255;

/** `smoothstep(0.30, 0.0, y) * 0.055` sampled every 5% of the height. */
const SheenPeak = 0.055;
const SheenLocations = [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3] as const;
const SheenColors = SheenLocations.map((y) => {
  const t = Math.min(1, Math.max(0, 1 - y / 0.3));
  const alpha = t * t * (3 - 2 * t) * SheenPeak;
  return `rgba(255, 255, 255, ${alpha.toFixed(5)})`;
}) as unknown as readonly [string, string, ...string[]];

const BorderStops = [
  { offset: 0, opacity: 0x64 / 255 },
  { offset: 0.48, opacity: 0x20 / 255 },
  { offset: 1, opacity: 0x36 / 255 },
] as const;
//#endregion

//#region Frost Backdrop
/**
 * Absolutely-positioned frosted glass layers. Place as the first child of a
 * pill-shaped (fully rounded) container with `overflow: hidden`.
 */
export function FrostBackdrop() {
  const blurTarget = use(FrostTargetContext);
  //? `useId()` contains characters that aren't valid in an SVG `url(#id)`.
  const gradientId = `frost-border-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [size, setSize] = useState({ width: 0, height: 0 });

  const density = PixelRatio.get();
  const reductionFactor =
    (BlurIntensity * BlurScaleFactor) / (BlurRadiusDp * density);
  // `Math.max(1.5f, 1.05f * density)` px in the reference.
  const strokeWidth = Math.max(1.5 / density, 1.05);
  const radius = Math.min(size.width, size.height) / 2;

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width !== size.width || height !== size.height) {
      setSize({ width, height });
    }
  };

  return (
    <View
      pointerEvents="none"
      onLayout={onLayout}
      style={[styles.absolute, { borderRadius: radius }]}
    >
      {blurTarget ? (
        <BlurView
          blurTarget={blurTarget}
          blurMethod="dimezisBlurViewSdk31Plus"
          tint="dark"
          intensity={BlurIntensity}
          blurReductionFactor={reductionFactor}
          style={[styles.absolute, { borderRadius: radius }]}
        />
      ) : null}
      <View
        style={[
          styles.absolute,
          { backgroundColor: TintColor, opacity: TintOpacity },
        ]}
      />
      <Image
        source={require("~/resources/images/frost-grain.png")}
        resizeMode="repeat"
        style={styles.absolute}
      />
      <LinearGradient
        colors={SheenColors}
        locations={SheenLocations}
        style={styles.absolute}
      />
      {size.width > 0 && size.height > 0 ? (
        <Svg width={size.width} height={size.height} style={styles.absolute}>
          <Defs>
            <SvgGradient
              id={gradientId}
              gradientUnits="userSpaceOnUse"
              x1={0}
              y1={0}
              x2={size.width}
              y2={size.height}
            >
              {BorderStops.map(({ offset, opacity }) => (
                <Stop
                  key={offset}
                  offset={offset}
                  stopColor="#FFFFFF"
                  stopOpacity={opacity}
                />
              ))}
            </SvgGradient>
          </Defs>
          <Rect
            x={strokeWidth / 2}
            y={strokeWidth / 2}
            width={size.width - strokeWidth}
            height={size.height - strokeWidth}
            rx={Math.max(0, radius - strokeWidth / 2)}
            fill="none"
            stroke={`url(#${gradientId})`}
            strokeWidth={strokeWidth}
          />
        </Svg>
      ) : null}
    </View>
  );
}
//#endregion

const styles = StyleSheet.create({
  absolute: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    overflow: "hidden",
  },
  fill: { flex: 1 },
});
