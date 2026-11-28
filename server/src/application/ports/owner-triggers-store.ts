/** The file of owner-language triggers for built-in skills, as a document. */
export interface OwnerTriggersDocument {
  /** The language the triggers are written in; absent in a file written by hand. */
  language?: string;
  triggers: Record<string, string>;
}

export interface OwnerTriggersStore {
  document(): OwnerTriggersDocument;
  write(document: OwnerTriggersDocument): void;
}
