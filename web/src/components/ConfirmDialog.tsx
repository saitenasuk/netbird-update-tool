import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

export interface ConfirmOptions {
  title: string;
  message: string;
  okLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

interface ConfirmDialogProps {
  open: boolean;
  options: ConfirmOptions | null;
  onResolve: (confirmed: boolean) => void;
}

export function ConfirmDialog({ open, options, onResolve }: ConfirmDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onResolve(false)}>
      <AlertDialogContent>
        <div className="flex flex-col gap-2 px-5 py-5">
          <AlertDialogTitle>{options?.title || "确认操作"}</AlertDialogTitle>
          <AlertDialogDescription>{options?.message || ""}</AlertDialogDescription>
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-border-subtle bg-surface-sub px-5 py-3">
          <AlertDialogCancel asChild>
            <Button variant="ghost" size="sm" onClick={() => onResolve(false)}>
              {options?.cancelLabel || "取消"}
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button
              variant={options?.danger ? "danger" : "primary"}
              size="sm"
              onClick={() => onResolve(true)}
            >
              {options?.okLabel || "确定"}
            </Button>
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
