import { useCallback } from 'react';
import { useRouter } from 'expo-router';

import type { SharedContent } from '@/core/share-intent';
import { putSharedContent } from '@/features/share-inbox';
import { useInboundShare } from '@/platform/share-intent';

/**
 * Routes inbound shares to the expert picker. Mounted only in the signed-in
 * branch: a share that arrives before sign-in stays in the native module
 * and is read when this mounts after login.
 */
export function ShareIntentBridge() {
  const router = useRouter();
  const onShared = useCallback(
    (content: SharedContent) => {
      putSharedContent(content);
      router.push('/share');
    },
    [router],
  );
  useInboundShare(onShared);
  return null;
}
