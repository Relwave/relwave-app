export const themeVariants = {
  blue: "Blue",
  slate: "Slate",
  green: "Green",
  purple: "Purple",
  orange: "Orange",
  rose: "Rose",
} as const;

export type ThemeVariant = keyof typeof themeVariants;
export const defaultVariant: ThemeVariant = "blue";
