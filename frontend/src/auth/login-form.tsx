import { useEffect, useRef, useState, type FormEvent } from "react"
import { AlertCircleIcon, EyeIcon, EyeOffIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { useAuth } from "./auth-provider"

export function LoginForm() {
  const { login, error, retryAfterSeconds } = useAuth()
  const [nik, setNik] = useState("")
  const [password, setPassword] = useState("")
  const [showPassword, setShowPassword] = useState(false)
  const [pending, setPending] = useState(false)
  const [nikError, setNikError] = useState<string | null>(null)
  const [passwordError, setPasswordError] = useState<string | null>(null)

  const nikInputRef = useRef<HTMLInputElement>(null)
  const passwordInputRef = useRef<HTMLInputElement>(null)
  const errorAlertRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (error && errorAlertRef.current) {
      errorAlertRef.current.focus()
    }
  }, [error])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    const nextNikError = nik.trim() === "" ? "NIK wajib diisi." : null
    const nextPasswordError =
      password.trim() === "" ? "Password wajib diisi." : null

    setNikError(nextNikError)
    setPasswordError(nextPasswordError)

    if (nextNikError) {
      nikInputRef.current?.focus()
      return
    }
    if (nextPasswordError) {
      passwordInputRef.current?.focus()
      return
    }

    setPending(true)
    try {
      await login(nik, password)
      setPassword("")
    } catch {
      // Pesan error dikelola oleh AuthProvider dan ditampilkan pada Alert.
    } finally {
      setPending(false)
    }
  }

  return (
    <Card className="w-full max-w-md">
      <CardHeader>
        <CardTitle>Masuk Akun Toko</CardTitle>
        <CardDescription>
          Gunakan NIK dan password yang terdaftar untuk mengakses Bucket List.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-6">
          {error ? (
            <Alert
              ref={errorAlertRef}
              variant="destructive"
              tabIndex={-1}
              aria-live="assertive"
            >
              <AlertCircleIcon />
              <AlertTitle>Gagal Masuk</AlertTitle>
              <AlertDescription>
                <p>{error}</p>
                {retryAfterSeconds !== null ? (
                  <p>Coba lagi dalam {retryAfterSeconds} detik.</p>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}

          <FieldGroup>
            <Field data-invalid={Boolean(nikError) || undefined}>
              <FieldLabel htmlFor="login-nik">NIK</FieldLabel>
              <Input
                ref={nikInputRef}
                id="login-nik"
                name="nik"
                type="text"
                autoComplete="username"
                placeholder="Masukkan NIK"
                value={nik}
                disabled={pending}
                aria-invalid={Boolean(nikError) || undefined}
                onChange={(event) => {
                  setNik(event.target.value)
                  if (nikError) setNikError(null)
                }}
              />
              {nikError ? <FieldError>{nikError}</FieldError> : null}
            </Field>

            <Field data-invalid={Boolean(passwordError) || undefined}>
              <FieldLabel htmlFor="login-password">Password</FieldLabel>
              <div className="relative flex items-center">
                <Input
                  ref={passwordInputRef}
                  id="login-password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  placeholder="Masukkan password"
                  value={password}
                  disabled={pending}
                  aria-invalid={Boolean(passwordError) || undefined}
                  className="pr-10"
                  onChange={(event) => {
                    setPassword(event.target.value)
                    if (passwordError) setPasswordError(null)
                  }}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={pending}
                  aria-label={
                    showPassword ? "Sembunyikan password" : "Tampilkan password"
                  }
                  aria-pressed={showPassword}
                  className="absolute right-1 rounded-full"
                  onClick={() => setShowPassword((prev) => !prev)}
                >
                  {showPassword ? <EyeOffIcon /> : <EyeIcon />}
                </Button>
              </div>
              {passwordError ? <FieldError>{passwordError}</FieldError> : null}
            </Field>
          </FieldGroup>

          <Button
            type="submit"
            disabled={pending}
            className="w-full rounded-full"
          >
            {pending ? <Spinner data-icon="inline-start" /> : null}
            {pending ? "Memproses..." : "Masuk"}
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}
