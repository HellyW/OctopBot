import * as lucide from 'lucide-react-native';
import type { LucideIcon } from 'lucide-react-native';

import { lucideIconsByServerName } from '@/utils/lucide-icon-name';

/**
 * Lucide glyph for a server `icon_name` (expert templates and quick prompts).
 * Any name the lucide package exports resolves, including older aliases the
 * server still sends (`home`, `bar-chart-3`). Unknown names yield undefined —
 * call sites fall back to no glyph / the agent's initial. Look up inline at
 * the use site: the compiler's static-components rule cannot see through a
 * helper call.
 */
export const EXPERT_ICONS: Partial<Record<string, LucideIcon>> = lucideIconsByServerName(
  lucide as unknown as Record<string, unknown>,
);
