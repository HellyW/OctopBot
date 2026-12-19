import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';

import { AgentAvatar } from '@/components/AgentAvatar';
import { ListGroup, ListRow } from '@/components/List';
import { useAppShell } from '@/features/app-shell';
import { putChatHandoff } from '@/features/chat-handoff';
import { peekSharedContent, takeSharedContent } from '@/features/share-inbox';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { useTabBarFootprint } from '@/platform/tab-bar';
import {
  continuousCorners,
  layout,
  radius,
  typeScale,
  useReadableGutters,
  useTokens,
} from '@/theme';

/**
 * Expert picker for content shared in from another app. Picking an expert
 * opens a new conversation with the shared text as an editable draft and
 * shared files uploading as attachment chips — nothing auto-sends.
 */
export function ShareInboxScreen() {
  const tokens = useTokens();
  const { t: strings } = useI18n();
  const router = useRouter();
  const { drawerGroups } = useAppShell();
  const tabBarFootprint = useTabBarFootprint();
  const gutters = useReadableGutters();
  const [shared] = useState(() => peekSharedContent());

  const pick = (agentId: string, name: string) => {
    const content = takeSharedContent();
    if (!content) {
      router.back();
      return;
    }
    haptics.selection();
    const handoff = putChatHandoff(content.text, [], 'draft', undefined, content.files);
    router.replace({
      pathname: '/chat/[threadId]',
      params: { threadId: 'new', agent: agentId, title: name, handoff },
    });
  };

  return (
    <View style={[styles.screen, { backgroundColor: tokens.groupedBg }]}>
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        <ScreenHeader title={strings.shareInbox.title} onBack={() => router.back()} />
        <ScrollView
          contentContainerStyle={[styles.content, gutters, { paddingBottom: tabBarFootprint }]}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
        >
          <Text style={[styles.hint, { color: tokens.textSecondary }]}>
            {strings.shareInbox.hint}
          </Text>
          {shared ? (
            <View
              testID="share-inbox-preview"
              style={[styles.preview, { backgroundColor: tokens.overlaySubtle }]}
            >
              {shared.text ? (
                <Text numberOfLines={6} style={[styles.previewText, { color: tokens.textBody }]}>
                  {shared.text}
                </Text>
              ) : null}
              {shared.files.length > 0 ? (
                <Text style={[styles.previewFiles, { color: tokens.textSecondary }]}>
                  {strings.shareInbox.files(shared.files.length)}
                  {' · '}
                  {shared.files.map(file => file.filename).join(', ')}
                </Text>
              ) : null}
            </View>
          ) : (
            <Text style={[styles.hint, { color: tokens.textSecondary }]}>
              {strings.shareInbox.empty}
            </Text>
          )}
          {shared && drawerGroups.length > 0 ? (
            <ListGroup>
              {drawerGroups.map((group, index) => (
                <ListRow
                  key={group.agentId}
                  title={group.name}
                  leading={
                    <AgentAvatar
                      name={group.name}
                      iconName={group.iconName}
                      iconUrl={group.iconUrl}
                      color={group.color}
                      size={32}
                      fallbackTextSecondary={tokens.textSecondary}
                    />
                  }
                  disclosure
                  last={index === drawerGroups.length - 1}
                  testID={`share-expert-${group.agentId}`}
                  onPress={() => pick(group.agentId, group.name)}
                />
              ))}
            </ListGroup>
          ) : null}
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  safe: { flex: 1 },
  content: {
    paddingHorizontal: layout.screenMargin,
    paddingTop: 12,
    gap: 16,
  },
  hint: {
    ...typeScale.footnote,
  },
  preview: {
    ...continuousCorners,
    borderRadius: radius.card,
    padding: 14,
    gap: 8,
  },
  previewText: {
    ...typeScale.body,
  },
  previewFiles: {
    ...typeScale.footnote,
  },
});
