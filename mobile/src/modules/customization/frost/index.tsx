// Copyright (C) 2024 - present, MissingCore
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Nothing OS-style "frosted glass" surface (dark mode), modeled on the
 * heads-up notification glass drawn by NothingBlurShortcuts:
 *  1. 26dp blur of the content behind the surface.
 *  2. Lucent tint: `system_neutral1_900` @ alpha 0x62 (Android 12+),
 *     otherwise `#18181B` @ alpha 0x5A.
 *  3. Per-pixel micro-grain (±0.036 white / ±0.030 dark).
 *
 * The reference's top sheen and specular border are intentionally omitted.
 */

import { BlurTargetView, BlurView } from "expo-blur";
import type { ComponentRef } from "react";
import { createContext, use, useRef, useState } from "react";
import type { LayoutChangeEvent } from "react-native";
import {
  Image,
  PixelRatio,
  Platform,
  PlatformColor,
  StyleSheet,
  View,
} from "react-native";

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
//#endregion

//#region Frost Backdrop
/**
 * Absolutely-positioned frosted glass layers. Place as the first child of a
 * pill-shaped (fully rounded) container with `overflow: hidden`.
 */
export function FrostBackdrop() {
  const blurTarget = use(FrostTargetContext);
  const [size, setSize] = useState({ width: 0, height: 0 });

  const density = PixelRatio.get();
  const reductionFactor =
    (BlurIntensity * BlurScaleFactor) / (BlurRadiusDp * density);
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
