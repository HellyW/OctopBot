import { SpaceMono_400Regular, useFonts } from '@expo-google-fonts/space-mono';

/** Non-iOS targets load the bundled code face before first paint. */
export function useCodeFontReady(): boolean {
  const [loaded, error] = useFonts({ SpaceMono_400Regular });
  return loaded || error !== null;
}
