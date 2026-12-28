import { useState, type FormEvent } from "react";
import { Eye, EyeOff, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, FieldLabel } from "@/components/ui/input";
import { api } from "@/lib/api";

interface LoginViewProps {
  version: string;
  onSuccess: () => Promise<void>;
}

export function LoginView({ version, onSuccess }: LoginViewProps) {
  const [password, setPassword] = useState("");
  const [reveal, setReveal] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!password) {
      setError("请输入管理密码");
      return;
    }
    setError("");
    setSubmitting(true);
    try {
      await api.login(password);
      setPassword("");
      await onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : "登录失败");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex h-full min-h-dvh items-center justify-center bg-bg px-4 py-10">
      <div className="w-full max-w-[380px] rounded-2xl border border-border bg-surface p-7 shadow-sm">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft border border-info-border text-brand-text">
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-[17px] font-semibold leading-tight text-text">NetBird 更新台</h1>
            <p className="text-[12.5px] text-text-muted tabular">
              Zero-Agent 控制中心与客户端升级控制台{version ? ` · v${version}` : ""}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
          <div className="flex flex-col gap-1.5">
            <FieldLabel htmlFor="login-password">管理密码</FieldLabel>
            <div className="relative">
              <Input
                id="login-password"
                type={reveal ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                placeholder="输入控制台访问密码"
                autoFocus
                className="pr-10"
              />
              <button
                type="button"
                onClick={() => setReveal((r) => !r)}
                className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-sub hover:text-text cursor-pointer"
                aria-label={reveal ? "隐藏密码" : "显示密码"}
                aria-pressed={reveal}
              >
                {reveal ? (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-[12.5px] text-danger"
            >
              {error}
            </div>
          )}

          <Button type="submit" variant="primary" className="h-10 w-full" loading={submitting}>
            {submitting ? "登录中…" : "登录控制台"}
          </Button>
        </form>
      </div>
    </main>
  );
}
