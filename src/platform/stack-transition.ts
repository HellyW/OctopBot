import { Platform } from 'react-native';

/**
 * The platform's push, named for the native stack. iOS `default` is the real
 * UIKit push (parallax + interactive pop); Android's `default` is a crossfade,
 * so the shared HIG push idiom is requested there explicitly — a directional
 * slide whose reverse plays on system back (this navigator has no interactive
 * swipe-back on Android; `animationMatchesGesture` in `useStackAnimation`
 * covers the iOS swipe). Lives here so no layout asks which OS it is on.
 */
export const STACK_PUSH_ANIMATION: 'default' | 'slide_from_right' =
  Platform.OS === 'android' ? 'slide_from_right' : 'default';

/**
 * Whether the native stack emits transitionStart/transitionEnd here.
 * Whitelisted like the other capability flags: an unverified runtime (e.g.
 * the planned HarmonyOS port) must not pay the gate's timeout on every
 * open — a false negative only loses the deferred-fetch optimisation.
 * Lives here so feature code never asks which OS it is on.
 */
export const HAS_STACK_TRANSITION_EVENTS = Platform.OS === 'ios' || Platform.OS === 'android';

/**
 * Ordinary pushed screens keep the native edge-back gesture, but never the
 * full-screen pop recognizer. iOS 26+ enables that recognizer by default;
 * left implicit, a rightward drag anywhere in the app pops the navigation
 * stack, competing with drawers, panels and horizontally scrolling content
 * and making the app feel like a browser history stack. Naming `false`
 * here keeps one predictable rule on every stack and OS version.
 */
export const EDGE_BACK_GESTURE_OPTIONS = {
  fullScreenGestureEnabled: false,
} as const;

/**
 * Screens whose horizontal drag already has an in-app owner must not also
 * expose the native stack's interactive pop. On a conversation, rightward
 * means the session drawer and leftward means the right-hand panel; in the
 * agent browser, horizontal movement belongs to the remote page. Leaving
 * the stack gesture enabled makes the same drag race those owners and can
 * read as a web-history back swipe instead of the app's own interaction.
 * Explicit header/back controls remain available, and ordinary pushed
 * screens keep the system edge-back gesture.
 */
export const HORIZONTAL_GESTURE_OWNED_OPTIONS = {
  ...EDGE_BACK_GESTURE_OPTIONS,
  gestureEnabled: false,
} as const;
