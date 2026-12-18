/** Props shared by the drawn (default) and system (iOS) paste controls. */
export interface PasteAttachmentButtonProps {
  /** Localized "Paste image" label for the drawn control / accessibility. */
  label: string;
  /** The system paste control hands over image data directly (iOS). */
  onPasteImage: (dataUri: string) => void;
  /** Drawn control: the caller reads the pasteboard itself. */
  onPaste: () => void;
}
