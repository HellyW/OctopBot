import * as lucide from 'lucide-react-native';

import { lucideIconsByServerName } from '@/utils/lucide-icon-name';

import type React from 'react';

import type { AppIconProps } from './icons.types';

const ICONS = lucideIconsByServerName<React.ComponentType<AppIconProps>>(lucide);

export function hasServerIcon(name?: string | null): boolean {
  return Boolean(name && ICONS[name]);
}

export function ServerIcon({ name, size = 24, color }: { name?: string | null } & AppIconProps) {
  const Icon = name ? ICONS[name] : undefined;
  return Icon ? <Icon size={size} color={color} /> : null;
}
