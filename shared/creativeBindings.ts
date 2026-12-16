export const creativeBindings = {
  clipStudio: { web: 'openreel', label: 'ui.videoEditorActions.text.801f1d23', agent: 'editor-primary' },
  threeDDirector: { web: 'previs-world-app', label: 'ui.navigation.label.1386e28f', agent: 'director-primary' },
} as const;

export type CreativeBinding = keyof typeof creativeBindings;

export function isCreativeBinding(type: string): type is CreativeBinding {
  return Object.hasOwn(creativeBindings, type);
}

/** Manifest-declared legacy canvas node types this plugin supplies a runtime for. */
export function hasCanvasBindings(manifest: { canvasNodeTypes?: string[] }) {
  return Array.isArray(manifest.canvasNodeTypes) && manifest.canvasNodeTypes.some(isCreativeBinding);
}

export function manifestProvidesBinding(manifest: { canvasNodeTypes?: string[] }, type: CreativeBinding) {
  return Array.isArray(manifest.canvasNodeTypes) && manifest.canvasNodeTypes.includes(type);
}

export function hasNativeEntries(entries: Record<string, string> | undefined) {
  return Boolean(entries?.node && entries.workspace && entries.layout && entries.styles);
}
