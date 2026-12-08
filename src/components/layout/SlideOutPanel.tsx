import { useRef } from "react";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { ScrollArea } from "@/components/ui/scroll-area";

interface SlideOutPanelProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  width?: string;
  disableScroll?: boolean;
}

export default function SlideOutPanel({
  isOpen,
  onClose,
  title,
  children,
  width = "400px",
  disableScroll = false,
}: SlideOutPanelProps) {
  const opener = useRef<HTMLElement | null>(null);
  return (
    <Sheet
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        aria-describedby={undefined}
        className="gap-0 max-w-full sm:max-w-full"
        style={{ width }}
        onOpenAutoFocus={() => {
          opener.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
        }}
        onCloseAutoFocus={(event) => {
          if (opener.current?.isConnected) {
            event.preventDefault();
            opener.current.focus();
          }
        }}
      >
        <SheetTitle className="shrink-0 truncate border-b border-border py-4 pl-6 pr-12">
          {title}
        </SheetTitle>
        {disableScroll ? (
          <div className="min-h-0 flex-1 overflow-hidden">{children}</div>
        ) : (
          <ScrollArea className="min-h-0 flex-1 px-6 py-4 [&_[data-radix-scroll-area-viewport]>div]:!block">
            {children}
          </ScrollArea>
        )}
      </SheetContent>
    </Sheet>
  );
}
