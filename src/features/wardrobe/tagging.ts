type TaggingSuggestions = Readonly<
  Record<string, { value: string; confidence: number }>
>;

export interface TaggingProvider {
  suggest(image: Blob): Promise<TaggingSuggestions | null>;
}

export const taggingProvider: TaggingProvider = {
  async suggest() {
    return null;
  },
};
