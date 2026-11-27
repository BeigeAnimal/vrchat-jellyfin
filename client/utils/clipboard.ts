// client/utils/clipboard.ts

/**
 * Copies text to the clipboard over both HTTPS (`navigator.clipboard`) and plain HTTP
 * LAN pages (`execCommand('copy')` inside the modal container so HeroUI's focus trap
 * doesn't steal focus away from the selection).
 */
export async function copyTextToClipboard(
  text: string,
  containerEl?: HTMLElement | null,
  inputEl?: HTMLInputElement | null,
): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  if (inputEl) {
    try {
      inputEl.focus();
      inputEl.select();
      inputEl.setSelectionRange(0, text.length);
      if (document.execCommand('copy')) {
        return true;
      }
    } catch {
      // Fall through to temporary textarea
    }
  }

  const host = containerEl || document.body;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '0';
  textarea.style.left = '0';
  textarea.style.width = '1px';
  textarea.style.height = '1px';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';
  host.appendChild(textarea);

  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    host.removeChild(textarea);
  }
}
