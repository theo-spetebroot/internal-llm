import { useEffect } from 'react';
import { useNavigate } from 'react-router';

/** How the shortcut is written (keyboard hint, tooltips). */
export function newConversationShortcutLabel(): string {
  return 'Alt+N';
}

/** Value of `aria-keyshortcuts` for the controls that start a new conversation. */
export const NEW_CONVERSATION_ARIA_SHORTCUTS = 'Alt+N';

/**
 * Alt+N, on the physical key (`event.code`): with Alt held, the character depends on the layout,
 * and Caps Lock changes its case. Any other modifier is refused, in particular Ctrl+Alt, which is
 * how Windows reports AltGr on an AZERTY keyboard.
 */
function isNewConversationKey(event: KeyboardEvent): boolean {
  return (
    event.code === 'KeyN' && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
  );
}

/**
 * Alt+N opens a new conversation from anywhere in the app, like the "Nouvelle conversation"
 * button, including while typing: it types no character.
 */
export function useNewConversationShortcut(onTrigger?: () => void): void {
  const navigate = useNavigate();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isNewConversationKey(event)) return;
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
