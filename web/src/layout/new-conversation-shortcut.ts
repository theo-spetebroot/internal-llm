import { useEffect } from 'react';
import { useNavigate } from 'react-router';

function isApplePlatform(): boolean {
  return /Mac|iPhone|iPad/.test(navigator.userAgent);
}

/** How the shortcut is written for this platform (keyboard hint, tooltips). */
export function newConversationShortcutLabel(): string {
  return isApplePlatform() ? '⌥N' : 'Alt+N';
}

/** Value of `aria-keyshortcuts` for the controls that start a new conversation (Option is Alt). */
export const NEW_CONVERSATION_ARIA_SHORTCUTS = 'Alt+N';

/**
 * Alt+N, on the physical key (`event.code`): with Alt held, the character depends on the layout
 * (on a Mac, Option+N is the dead key of "~"), and Caps Lock changes its case. Any other modifier
 * is refused, in particular Ctrl+Alt, which is how Windows reports AltGr on an AZERTY keyboard.
 */
function isNewConversationKey(event: KeyboardEvent): boolean {
  return (
    event.code === 'KeyN' && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
  );
}

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

/** Whether typing in this element produces text: a text input, a textarea, an editable area. */
export function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(target.type);
  if (target instanceof HTMLTextAreaElement) return true;
  return target.closest('[contenteditable]:not([contenteditable="false"])') !== null;
}

/**
 * Alt+N opens a new conversation from anywhere in the app, like the "Nouvelle conversation"
 * button, including while typing: it types no character on Windows and Linux. On a Mac it is
 * ⌥N, which is how the tilde is typed, so it stays inactive in text fields.
 */
export function useNewConversationShortcut(onTrigger?: () => void): void {
  const navigate = useNavigate();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isNewConversationKey(event)) return;
      if (isApplePlatform() && isTextEntry(event.target)) return;
      event.preventDefault();
      onTrigger?.();
      // A new history entry each time: the home page re-mounts and focuses its composer, even
      // when it is already open.
      void navigate('/', { state: { newConversation: Date.now() } });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [navigate, onTrigger]);
}
