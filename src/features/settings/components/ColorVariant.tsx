import { Check } from "lucide-react";
import { useThemeVariant } from "@/features/settings/hooks/useThemeVariant";
import { themeVariants, type ThemeVariant } from "@/lib/themes";

const ACCENT_THEMES: ThemeVariant[] = ["blue", "slate", "green", "purple", "orange", "rose"];

export default function ColorVariant() {
  const { variant, setVariant } = useThemeVariant();

  return (
    <section aria-labelledby="accent-color-heading" className="space-y-3">
      <h3 id="accent-color-heading" className="text-sm font-medium">
        Accent color
      </h3>
      <div className="flex flex-wrap gap-2">
        {ACCENT_THEMES.map((key) => (
          <button
            key={key}
            type="button"
            title={themeVariants[key]}
            aria-label={`Select ${themeVariants[key]} accent`}
            aria-pressed={variant === key}
            onClick={() => setVariant(key)}
            className="control-focus inline-flex size-compact items-center justify-center rounded-full text-primary-foreground hover:ring-2 hover:ring-control-border"
            style={{ backgroundColor: `var(--accent-${key})` }}
          >
            {variant === key && <Check className="size-3.5" aria-hidden="true" />}
          </button>
        ))}
      </div>
    </section>
  );
}
