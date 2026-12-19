import { useEffect, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { SvgXml } from 'react-native-svg';

import { ServerIcon, hasServerIcon } from '@/platform/server-icon';
import { useAuth } from '@/features/auth';
import { UI_FONT, useTokens } from '@/theme';
import { isSvgUrl } from '@/utils/avatar-url';
import { tintHex } from '@/utils/color';

// SvgXml logs parse failures via console.error by default (a red LogBox
// banner in dev). Some server avatars use syntax its slim parser rejects;
// swallow the log and let `fallback` render instead.
const silenceSvgError = () => undefined;

// Fetched SVG text by URL for the life of the app, so remounting an avatar
// (Experts, Automation, every Usage row) does not download it again. A
// failed fetch is not cached, so the next mount tries again. Capped, oldest
// first, so changing portrait URLs cannot grow it without bound.
const SVG_CACHE_LIMIT = 64;
const svgTextCache = new Map<string, string>();
const svgRequests = new Map<string, Promise<string>>();

function fetchSvgText(url: string): Promise<string> {
  const cached = svgTextCache.get(url);
  if (cached !== undefined) {
    return Promise.resolve(cached);
  }
  const pending = svgRequests.get(url);
  if (pending) {
    return pending;
  }
  const request = fetch(url)
    .then(r => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
    .then(text => {
      if (svgTextCache.size >= SVG_CACHE_LIMIT) {
        const oldest = svgTextCache.keys().next().value;
        if (oldest !== undefined) {
          svgTextCache.delete(oldest);
        }
      }
      svgTextCache.set(url, text);
      return text;
    })
    .finally(() => {
      svgRequests.delete(url);
    });
  svgRequests.set(url, request);
  return request;
}

/**
 * Expert avatar: the backend-provided portrait (`icon_url`) when it loads
 * and parses, else the agent's brand color as a soft tile with its server
 * icon (`icon_name`), else the initial letter. Backend avatars are relative
 * paths on the server, resolved against the session base URL. The SVG text
 * is fetched and handed to SvgXml (not SvgUri) so parse errors can be
 * silenced and degraded to the fallback instead of logging a red banner.
 */
export function AgentAvatar({
  name,
  iconName,
  iconUrl,
  color,
  size = 36,
  fallbackTextSecondary,
}: {
  name: string;
  iconName?: string | null;
  iconUrl?: string | null;
  color?: string | null;
  size?: number;
  /** Text color for the fallback initial when no brand color exists. */
  fallbackTextSecondary: string;
}) {
  const t = useTokens();
  const { baseUrl } = useAuth();
  const hasIcon = hasServerIcon(iconName);
  // An unparseable brand color falls back to the neutral token pair, which
  // also keeps the tile visible in dark mode.
  const brandTint = tintHex(color, 0.14);
  const fg = brandTint && color ? color : fallbackTextSecondary;

  const resolvedUrl = iconUrl
    ? iconUrl.startsWith('http')
      ? iconUrl
      : `${baseUrl ?? ''}${iconUrl}`
    : null;
  const isSvg = resolvedUrl ? isSvgUrl(resolvedUrl) : false;

  const [svg, setSvg] = useState<{ url: string; xml: string } | null>(null);
  // A raster portrait that fails to load (404, auth-protected path) falls
  // back to the icon or initial instead of leaving an empty circle.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!resolvedUrl || !isSvg) {
      return;
    }
    let cancelled = false;
    fetchSvgText(resolvedUrl)
      .then(text => {
        if (!cancelled) {
          setSvg({ url: resolvedUrl, xml: text });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSvg(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [resolvedUrl, isSvg]);
  // Only use the fetched XML once it belongs to the current URL, so a
  // stale portrait never flashes for a different expert. A cached portrait
  // draws on the first frame.
  const svgXml =
    svg && svg.url === resolvedUrl
      ? svg.xml
      : resolvedUrl && isSvg
        ? (svgTextCache.get(resolvedUrl) ?? null)
        : null;
  const rasterUrl = resolvedUrl && !isSvg && failedUrl !== resolvedUrl ? resolvedUrl : null;

  const fallback = hasIcon ? (
    <ServerIcon name={iconName} size={Math.round(size * 0.5)} color={fg} />
  ) : (
    <Text allowFontScaling={false} style={[styles.initial, { color: fg, fontSize: size * 0.42 }]}>
      {name.slice(0, 1)}
    </Text>
  );

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.tile,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: brandTint ?? t.overlaySubtle,
        },
      ]}
    >
      {resolvedUrl && isSvg && svgXml ? (
        <SvgXml
          xml={svgXml}
          width={size}
          height={size}
          onError={silenceSvgError}
          fallback={fallback}
        />
      ) : rasterUrl ? (
        <Image
          source={{ uri: rasterUrl }}
          style={{ width: size, height: size }}
          resizeMode="cover"
          onError={() => {
            setFailedUrl(rasterUrl);
          }}
        />
      ) : (
        fallback
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  initial: {
    fontFamily: UI_FONT,
    fontWeight: '600',
    lineHeight: undefined,
  },
});
