export const banner = (title: string): string => `==== ${title} ====`;
export const footer = (text: string): string => `---- ${text} ----`;
export const divider = (width = 20): string => "-".repeat(width);
export const badge = (label: string): string => `[${label}]`;
