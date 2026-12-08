import { useTheme } from "@/components/providers/ThemeProvider";
import { Button } from "@/components/ui/button";

const themeOptions = [
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
  { value: "system", label: "System" },
] as const;

export default function ThemeMode() {
  const { theme, setTheme } = useTheme();

  return (
    <section aria-labelledby="theme-mode-heading" className="space-y-3">
      <h3 id="theme-mode-heading" className="text-sm font-medium">
        Theme
      </h3>
      <div className="flex flex-wrap gap-1">
        {themeOptions.map(({ value, label }) => (
          <Button
            key={value}
            type="button"
            variant="ghost"
            aria-pressed={theme === value}
            onClick={() => setTheme(value)}
            className="aria-pressed:bg-selection aria-pressed:text-foreground"
          >
            {label}
          </Button>
        ))}
      </div>
    </section>
  );
}
