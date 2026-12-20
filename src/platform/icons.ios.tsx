import { SymbolView, type SFSymbol } from 'expo-symbols';

import type { AppIcon, AppIconProps } from './icons.types';

export type { AppIcon, AppIconProps, LucideIcon } from './icons.types';

/**
 * Native SF Symbols behind the app's shared icon names. Call sites keep the
 * Lucide-shaped props they already use; stroke width becomes symbol weight,
 * and a filled Lucide glyph becomes the filled symbol variant where mapped.
 */
function symbol(name: SFSymbol): AppIcon {
  return function NativeSymbol({
    size = 24,
    color,
    strokeWidth,
    fill,
    style,
    testID,
  }: AppIconProps) {
    const weight =
      strokeWidth === undefined
        ? 'regular'
        : strokeWidth >= 2.4
          ? 'bold'
          : strokeWidth >= 2
            ? 'semibold'
            : strokeWidth <= 1.6
              ? 'light'
              : 'regular';
    return (
      <SymbolView
        name={name}
        size={size}
        weight={weight}
        tintColor={fill && fill !== 'none' ? fill : color}
        style={style}
        testID={testID}
      />
    );
  };
}

export const Activity = symbol('waveform.path.ecg');
export const Airplay = symbol('airplayvideo');
export const ArrowLeft = symbol('arrow.left');
export const ArrowRight = symbol('arrow.right');
export const AudioLines = symbol('waveform');
export const BadgeCheck = symbol('checkmark.seal');
export const Bell = symbol('bell');
export const Blocks = symbol('square.grid.2x2');
export const Bluetooth = symbol('dot.radiowaves.left.and.right');
export const BookOpen = symbol('book');
export const CalendarClock = symbol('calendar.badge.clock');
export const CalendarDays = symbol('calendar');
export const CalendarPlus = symbol('calendar.badge.plus');
export const Camera = symbol('camera');
export const Captions = symbol('captions.bubble');
export const Car = symbol('car');
export const ChartNoAxesColumn = symbol('chart.bar');
export const Check = symbol('checkmark');
export const ChevronDown = symbol('chevron.down');
export const ChevronLeft = symbol('chevron.left');
export const ChevronRight = symbol('chevron.right');
export const ChevronUp = symbol('chevron.up');
export const ChevronsUpDown = symbol('chevron.up.chevron.down');
export const CircleAlert = symbol('exclamationmark.circle');
export const CircleCheck = symbol('checkmark.circle');
export const CirclePause = symbol('pause.circle');
export const CircleStop = symbol('stop.circle');
export const CircleX = symbol('xmark.circle.fill');
export const Clipboard = symbol('doc.on.clipboard');
export const ClipboardPaste = symbol('doc.on.clipboard');
export const Clock = symbol('clock');
export const CloudOff = symbol('icloud.slash');
export const Copy = symbol('doc.on.doc');
export const CornerDownLeft = symbol('return');
export const Cpu = symbol('cpu');
export const Delete = symbol('delete.left');
export const Ellipsis = symbol('ellipsis');
export const ExternalLink = symbol('arrow.up.right.square');
export const Eye = symbol('eye');
export const EyeOff = symbol('eye.slash');
export const File = symbol('doc');
export const FileText = symbol('doc.text');
export const FileUp = symbol('doc.badge.plus');
export const Film = symbol('film');
export const Folder = symbol('folder');
export const Globe = symbol('globe');
export const Hammer = symbol('hammer');
export const Hand = symbol('hand.raised');
export const Headphones = symbol('headphones');
export const HeartPulse = symbol('heart.text.square');
export const Image = symbol('photo');
export const Images = symbol('photo.on.rectangle');
export const Info = symbol('info.circle.fill');
export const KeyRound = symbol('key');
export const ListChecks = symbol('checklist');
export const ListTodo = symbol('list.bullet.clipboard');
export const Lock = symbol('lock');
export const MapPin = symbol('mappin.and.ellipse');
export const Maximize2 = symbol('arrow.up.left.and.arrow.down.right');
export const MessageCircleQuestion = symbol('questionmark.bubble');
export const MessageSquare = symbol('bubble.left');
export const MessageSquarePlus = symbol('plus.bubble');
export const MessagesSquare = symbol('bubble.left.and.bubble.right');
export const Mic = symbol('mic');
export const MicOff = symbol('mic.slash');
export const Minimize2 = symbol('arrow.down.right.and.arrow.up.left');
export const Minus = symbol('minus');
export const Music = symbol('music.note');
export const Pencil = symbol('pencil');
export const Phone = symbol('phone');
export const Pin = symbol('pin');
export const Play = symbol('play.fill');
export const Plus = symbol('plus');
export const RefreshCw = symbol('arrow.clockwise');
export const RotateCw = symbol('arrow.clockwise');
export const ScanFace = symbol('faceid');
export const Search = symbol('magnifyingglass');
export const Settings = symbol('gearshape');
export const Share = symbol('square.and.arrow.up');
export const ShieldCheck = symbol('checkmark.shield');
export const SlidersHorizontal = symbol('slider.horizontal.3');
export const Smartphone = symbol('iphone');
export const Sparkles = symbol('sparkles');
export const Speech = symbol('bubble.left.and.text.bubble.right');
export const Square = symbol('stop.fill');
export const Table2 = symbol('tablecells');
export const Terminal = symbol('terminal');
export const Trash2 = symbol('trash');
export const TriangleAlert = symbol('exclamationmark.triangle');
export const Undo2 = symbol('arrow.uturn.backward');
export const UserPlus = symbol('person.badge.plus');
export const Users = symbol('person.2');
export const Volume2 = symbol('speaker.wave.2');
export const WrapText = symbol('text.alignleft');
export const X = symbol('xmark');
export const Zap = symbol('bolt');
export const ArrowUp = symbol('arrow.up');
export const EllipsisVertical = symbol('ellipsis');
export const FolderOpen = symbol('folder');
export const Menu = symbol('line.3.horizontal');
export const Puzzle = symbol('puzzlepiece.extension');
export const LayoutGrid = symbol('square.grid.2x2');
