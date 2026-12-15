"use client";

import { useState, type FormEvent } from "react";
import Image from "next/image";

export type AuthMode = "login" | "create" | "reset";

type AuthScreenProps = {
  busy: boolean;
  error: string;
  onSubmit: (mode: AuthMode, email: string, password: string) => Promise<boolean>;
};

export default function AuthScreen({ busy, error, onSubmit }: AuthScreenProps) {
  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [sentReset, setSentReset] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSentReset(false);
    if (await onSubmit(mode, email.trim(), password) && mode === "reset") setSentReset(true);
  };

  const title = mode === "create" ? "Crea tu cuenta" : mode === "reset" ? "Recupera tu acceso" : "Qué gusto verte";
  const description = mode === "create"
    ? "Guarda tus objetivos y tu agenda para tenerlos contigo."
    : mode === "reset"
      ? "Te enviaremos un enlace para elegir una contraseña nueva."
      : "Inicia sesión para continuar con tu día.";

  return (
    <main className="auth-shell">
      <section className="auth-card" aria-labelledby="auth-title">
        <a className="auth-brand" href="#inicio">
          <Image src="/mytime-calendar-check.svg" alt="" width={42} height={42} />
          <span>MyTime<small>TIEMPO CON INTENCIÓN</small></span>
        </a>
        <span className="eyebrow">TU ESPACIO PERSONAL</span>
        <h1 id="auth-title">{title}<span>.</span></h1>
        <p className="auth-description">{description}</p>
        {sentReset ? <p className="auth-success" role="status">Si hay una cuenta con ese correo, recibirás un enlace para recuperar el acceso.</p> : null}
        <form onSubmit={handleSubmit}>
          <label>Correo electrónico
            <input autoComplete="email" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="tu@correo.com" />
          </label>
          {mode !== "reset" && <label>Contraseña
            <input autoComplete={mode === "create" ? "new-password" : "current-password"} type="password" minLength={6} required value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Al menos 6 caracteres" />
          </label>}
          {error && <p className="auth-error" role="alert">{error}</p>}
          <button className="primary-button auth-submit" type="submit" disabled={busy}>
            {busy ? "Un momento…" : mode === "create" ? "Crear cuenta" : mode === "reset" ? "Enviar enlace" : "Iniciar sesión"}
          </button>
        </form>
        <div className="auth-links">
          {mode === "login" && <button type="button" onClick={() => { setMode("reset"); setSentReset(false); }}>¿Olvidaste tu contraseña?</button>}
          {mode === "reset" ? <button type="button" onClick={() => { setMode("login"); setSentReset(false); }}>Volver a iniciar sesión</button> : <button type="button" onClick={() => { setMode(mode === "create" ? "login" : "create"); setSentReset(false); }}>{mode === "create" ? "Ya tengo una cuenta" : "Crear una cuenta"}</button>}
        </div>
        <p className="auth-note">Tus datos se guardan en tu cuenta y solo tú puedes verlos.</p>
      </section>
    </main>
  );
}
