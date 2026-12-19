import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';

import { AgentsApi } from '@/core/api/agents';
import {
  exceedsUploadLimit,
  toTurnAttachment,
  type AttachSource,
  type PendingAttachment,
} from '@/core/api/attachments';
import { OctopApiError } from '@/core/api/errors';
import type { HttpClient } from '@/core/api/http';
import type { TurnAttachment } from '@/core/api/types';
import { SettingsApi } from '@/core/api/settings';
import { useAuth } from '@/features/auth';
import { useI18n } from '@/i18n/I18nProvider';
import { materializePastedImage, readClipboardAttachment } from '@/platform/clipboard-attachment';
import { pickDocuments } from '@/platform/document-picker';
import { openAppSettings } from '@/platform/linking';
import { MediaPickerError, pickImages, type PickedImage } from '@/platform/media-picker';
import { localFilePart } from '@/platform/multipart';

interface PendingState {
  /** Chips belong to one expert + login generation; a switch hides them. */
  agentId: string;
  generation: number;
  items: PendingAttachment[];
}

// Per-session cap cache: one fetch per client + login generation.
const limitCache = new WeakMap<HttpClient, { generation: number; mb: Promise<number> }>();

function maxUploadMb(client: HttpClient, generation: number): Promise<number> {
  const hit = limitCache.get(client);
  if (hit && hit.generation === generation) {
    return hit.mb;
  }
  const mb = new SettingsApi(client).getMaxUploadMb();
  limitCache.set(client, { generation, mb });
  return mb;
}

let nextId = 0;

/**
 * Screen-level attachment flow: system photo / camera / Files pickers
 * (via platform wrappers), size-cap check, upload to the expert workspace,
 * chips for the composer. The composer itself stays presentational.
 */
export function useImageAttachments(agentId: string) {
  const { httpClient, sessionGeneration } = useAuth();
  const { t: strings } = useI18n();
  const [state, setState] = useState<PendingState>({
    agentId,
    generation: sessionGeneration,
    items: [],
  });
  // Hide chips from a previous expert/session without an effect setState.
  const pending =
    state.agentId === agentId && state.generation === sessionGeneration ? state.items : [];

  // Late uploads from a previous session or expert must not land in a new one.
  const scopeRef = useRef({ agentId, sessionGeneration });
  useEffect(() => {
    scopeRef.current = { agentId, sessionGeneration };
  }, [agentId, sessionGeneration]);

  // Picked files by chip id, so a failed upload can be sent again without
  // asking the user to pick the file a second time. The scope says which
  // expert + login the chip belongs to, so files of replaced chips are let go.
  const sourcesRef = useRef(
    new Map<string, { file: PickedImage; agentId: string; generation: number }>(),
  );

  const patch = useCallback(
    (targetAgent: string, generation: number, id: string, next: Partial<PendingAttachment>) => {
      setState(prev =>
        prev.agentId !== targetAgent || prev.generation !== generation
          ? prev
          : {
              ...prev,
              items: prev.items.map(item => (item.id === id ? { ...item, ...next } : item)),
            },
      );
    },
    [],
  );

  const alertProblem = useCallback(
    (message: string) => {
      Alert.alert(strings.attachments.errorTitle, message);
    },
    [strings.attachments.errorTitle],
  );

  const alertPermissionDenied = useCallback(() => {
    Alert.alert(strings.attachments.errorTitle, strings.attachments.permissionDenied, [
      { text: strings.common.cancel, style: 'cancel' },
      { text: strings.attachments.openSettings, onPress: () => openAppSettings() },
    ]);
  }, [
    strings.attachments.errorTitle,
    strings.attachments.openSettings,
    strings.attachments.permissionDenied,
    strings.common.cancel,
  ]);

  /** Uploads one picked file into its chip; returns the alert detail on failure. */
  const uploadOne = useCallback(
    async (
      scope: { agentId: string; sessionGeneration: number },
      id: string,
      file: PickedImage,
    ): Promise<string | null> => {
      const stale = () =>
        scopeRef.current.agentId !== scope.agentId ||
        scopeRef.current.sessionGeneration !== scope.sessionGeneration;
      try {
        const result = await new AgentsApi(httpClient).upload(
          scope.agentId,
          localFilePart({
            uri: file.uri,
            name: file.filename,
            type: file.mimeType,
          }),
        );
        if (!stale()) {
          patch(scope.agentId, scope.sessionGeneration, id, {
            status: 'ready',
            attachment: toTurnAttachment(result, { localUri: file.uri }),
          });
        }
        return null;
      } catch (cause) {
        // A chip removed while it uploaded gets no alert.
        if (stale() || !sourcesRef.current.has(id)) {
          return null;
        }
        patch(scope.agentId, scope.sessionGeneration, id, { status: 'failed' });
        return cause instanceof OctopApiError && cause.message
          ? `${file.filename}: ${cause.message}`
          : file.filename;
      }
    },
    [httpClient, patch],
  );

  /**
   * The shared tail of every attach source — picker, files, paste: size
   * cap, chips, upload. A pasted screenshot is indistinguishable from a
   * picked photo from here on.
   */
  const enqueue = useCallback(
    async (picked: PickedImage[], fallbackKind: 'image' | 'file') => {
      const startScope = { ...scopeRef.current };
      const stale = () =>
        scopeRef.current.agentId !== startScope.agentId ||
        scopeRef.current.sessionGeneration !== startScope.sessionGeneration;
      if (picked.length === 0 || stale()) {
        return;
      }

      const limitMb = await maxUploadMb(httpClient, startScope.sessionGeneration);
      if (stale()) {
        return;
      }
      const oversize = picked.filter(file => exceedsUploadLimit(file.byteSize, limitMb));
      if (oversize.length > 0) {
        alertProblem(
          strings.attachments.oversize(oversize.map(i => i.filename).join(', '), limitMb),
        );
      }
      const accepted = picked.filter(file => !oversize.includes(file));
      if (accepted.length === 0) {
        return;
      }

      const kind = fallbackKind;
      const items: PendingAttachment[] = accepted.map(file => {
        nextId += 1;
        return {
          id: `att-${nextId}`,
          uri: file.uri,
          filename: file.filename,
          kind: file.mimeType.startsWith('image/') ? 'image' : kind,
          status: 'uploading',
        };
      });
      setState(prev => ({
        agentId: startScope.agentId,
        generation: startScope.sessionGeneration,
        items:
          prev.agentId === startScope.agentId && prev.generation === startScope.sessionGeneration
            ? [...prev.items, ...items]
            : items,
      }));

      // Chips of another expert or login were just replaced; let their files go.
      for (const [id, source] of sourcesRef.current) {
        if (
          source.agentId !== startScope.agentId ||
          source.generation !== startScope.sessionGeneration
        ) {
          sourcesRef.current.delete(id);
        }
      }
      accepted.forEach((file, index) =>
        sourcesRef.current.set(items[index].id, {
          file,
          agentId: startScope.agentId,
          generation: startScope.sessionGeneration,
        }),
      );
      const failed = await Promise.all(
        accepted.map((file, index) => uploadOne(startScope, items[index].id, file)),
      );
      const details = failed.filter((detail): detail is string => detail !== null);
      if (details.length > 0) {
        alertProblem(strings.attachments.uploadFailed(details.join(', ')));
      }
    },
    [alertProblem, httpClient, strings.attachments, uploadOne],
  );

  const pickAsync = useCallback(
    async (source: AttachSource): Promise<boolean> => {
      let picked: PickedImage[];
      try {
        if (source === 'paste') {
          const pasted = await readClipboardAttachment();
          if (!pasted) {
            alertProblem(strings.attachments.pasteEmpty);
            return false;
          }
          picked = [pasted];
        } else {
          picked = source === 'files' ? await pickDocuments() : await pickImages(source);
        }
      } catch (cause) {
        if (cause instanceof MediaPickerError && cause.code === 'denied') {
          alertPermissionDenied();
        } else {
          alertProblem(strings.attachments.unavailable);
        }
        return false;
      }
      await enqueue(picked, source === 'files' ? 'file' : 'image');
      return picked.length > 0;
    },
    [alertPermissionDenied, alertProblem, enqueue, strings.attachments],
  );

  /**
   * UI callbacks may ignore the result; the paste shortcut awaits it so a
   * failed read keeps the offer on screen instead of dismissing into
   * nothing. Problems surface as alerts either way.
   */
  const pick = useCallback(
    (source: AttachSource): Promise<boolean> => pickAsync(source),
    [pickAsync],
  );

  /**
   * The system paste control (iOS) hands image data over directly; it
   * joins the same upload flow as a picked photo.
   */
  const pasteImage = useCallback(
    (dataUri: string): boolean => {
      const file = materializePastedImage(dataUri);
      if (!file) {
        alertProblem(strings.attachments.pasteEmpty);
        return false;
      }
      void enqueue([file], 'image');
      return true;
    },
    [alertProblem, enqueue, strings.attachments.pasteEmpty],
  );

  /** Uploads a failed chip's file again; a no-op when the file is no longer held. */
  const retry = useCallback(
    (id: string) => {
      const source = sourcesRef.current.get(id);
      if (!source) {
        return;
      }
      const { file } = source;
      const scope = { ...scopeRef.current };
      patch(scope.agentId, scope.sessionGeneration, id, { status: 'uploading' });
      void uploadOne(scope, id, file).then(detail => {
        if (detail !== null) {
          alertProblem(strings.attachments.uploadFailed(detail));
        }
      });
    },
    [alertProblem, patch, strings.attachments, uploadOne],
  );

  const remove = useCallback((id: string) => {
    sourcesRef.current.delete(id);
    setState(prev => ({ ...prev, items: prev.items.filter(item => item.id !== id) }));
  }, []);

  const clear = useCallback(() => {
    sourcesRef.current.clear();
    setState(prev => ({ ...prev, items: [] }));
  }, []);

  /** Rehydrate already-uploaded attachments (draft handoff from the home
   * composer) as ready chips — no re-upload, they live in the workspace. */
  const seed = useCallback(
    (attachments: TurnAttachment[], append = false) => {
      // Seeded chips are already uploaded. A draft handoff replaces every
      // chip; editing a queued draft appends, so chips already staged in
      // the composer are not lost.
      if (!append) sourcesRef.current.clear();
      setState(prev => ({
        agentId,
        generation: sessionGeneration,
        items: [
          ...(append && prev.agentId === agentId && prev.generation === sessionGeneration
            ? prev.items
            : []),
          ...attachments.map(attachment => ({
            id: `seed-${(nextId += 1)}`,
            uri: attachment.local_uri ?? '',
            filename: attachment.filename ?? 'attachment',
            kind: attachment.type === 'image' ? ('image' as const) : ('file' as const),
            status: 'ready' as const,
            attachment,
          })),
        ],
      }));
    },
    [agentId, sessionGeneration],
  );

  /** Files shared in from another app join the same upload flow as picks. */
  const enqueueLocal = useCallback(
    (files: { uri: string; filename: string; mimeType: string; byteSize: number | null }[]) => {
      void enqueue(
        files.map(file => ({
          uri: file.uri,
          filename: file.filename,
          mimeType: file.mimeType,
          ...(file.byteSize !== null ? { byteSize: file.byteSize } : {}),
        })),
        'file',
      );
    },
    [enqueue],
  );

  return { pending, pick, pasteImage, retry, remove, clear, seed, enqueueLocal };
}
