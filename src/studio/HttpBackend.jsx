import { useEffect, useRef, useState } from "react";
import { getApp, getApps, initializeApp } from "firebase/app";
import { browserSessionPersistence, getAuth, onAuthStateChanged, sendPasswordResetEmail, setPersistence, signInWithEmailAndPassword, signOut } from "firebase/auth";
import { Modal } from "./StudioShell";
import { studioOperatorAuth } from './operator-auth';

const operatorAppName = "studio-http-operator";
const operatorAuth = studioOperatorAuth;

export async function requestBackend(action, payload = {}) {
  const user = operatorAuth().currentUser;
  if (!user || user.isAnonymous) {
    throw Object.assign(new Error("Ingresá con una cuenta habilitada para ejecutar APIs."), { status: 401 });
  }
  let response;
  try {
    const token = await user.getIdToken();
    response = await fetch("/api/studio-http", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action, ...payload }),
      cache: "no-store",
      redirect: "error",
    });
  } catch {
    throw new Error("No se pudo contactar al backend de APIs. Revisá tu conexión e intentá de nuevo.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || typeof data !== "object") {
    throw Object.assign(new Error(typeof data?.error === "string" ? data.error : "El backend de APIs no está disponible."), { status: response.status });
  }
  return data;
}

const listCredentials = async () => (await requestBackend("list")).credentials;
const createCredential = async (credential) => (await requestBackend("create", { credential })).credential;
const testRequest = async (config, variables) => (await requestBackend("test", { config, variables })).result;
const setupAssistance = async () => requestBackend("setup");
const createMobileTest = async (snapshot) => (await requestBackend("mobile_create", { snapshot })).snapshot;
const loadMobileTest = async (id) => (await requestBackend("mobile_load", { id })).snapshot;
const executeMobileTest = async (id, config, variables) => (await requestBackend("mobile_execute", { id, config, variables })).result;
const pollConsultas = async (id, id_sesion, desde) => (await requestBackend('mobile_consultas_poll', { id, id_sesion, desde })).result;
const responderConsultaPrueba = async (id, id_sesion, id_consulta, respuesta, alcance) => (await requestBackend('mobile_consultas_reply', { id, id_sesion, id_consulta, respuesta, alcance })).result;
const crearResguardo = async (input) => (await requestBackend('resguardo_crear', input)).resguardo;
const listarResguardos = async () => (await requestBackend('resguardo_listar')).resguardos;
const cargarResguardo = async (id) => requestBackend('resguardo_cargar', { id });

export function useHttpBackend() {
  const [user, setUser] = useState(null);
  const [accessOpen, setAccessOpen] = useState(false);
  const [backendReady, setBackendReady] = useState(false);
  useEffect(() => onAuthStateChanged(operatorAuth(), (next) => { setUser(next); setBackendReady(true); }), []);

  return {
    editorProps: {
      backendAccess: Boolean(user && !user.isAnonymous),
      backendReady,
      onRequestAccess: () => setAccessOpen(true),
      listCredentials,
      createCredential,
      testRequest,
      setupAssistance,
      createMobileTest,
      loadMobileTest,
      executeMobileTest,
      pollConsultas,
      responderConsultaPrueba,
      crearResguardo,
      listarResguardos,
      cargarResguardo,
    },
    access: accessOpen && <HttpOperatorLogin user={user} onClose={() => setAccessOpen(false)} />,
  };
}

function HttpOperatorLogin({ user, onClose }) {
  const formRef = useRef(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    setPending(true);
    setError("");
    setNotice("");
    try {
      const auth = operatorAuth();
      await setPersistence(auth, browserSessionPersistence);
      await signInWithEmailAndPassword(auth, fields.get("email"), fields.get("password"));
      onClose();
    } catch {
      setError("No se pudo iniciar sesión. Revisá el correo, la contraseña y que tu cuenta esté habilitada en Firebase.");
    } finally {
      form.elements.namedItem("password").value = "";
      setPending(false);
    }
  }

  async function resetPassword() {
    const email = formRef.current.elements.namedItem("email");
    if (pending || !email.reportValidity()) return;
    setPending(true);
    setError("");
    setNotice("");
    try {
      await sendPasswordResetEmail(operatorAuth(), email.value.trim());
      setNotice("Revisá tu correo para definir la contraseña de acceso.");
    } catch (failure) {
      if (failure.code === "auth/user-not-found") setNotice("Revisá tu correo para definir la contraseña de acceso.");
      else setError("No se pudo solicitar el correo. Revisá tu conexión e intentá de nuevo.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Modal title="Acceso al backend de APIs" onClose={onClose}>
      <p className="flow-hint">Usá la cuenta de Firebase habilitada para administrar credenciales y ejecutar solicitudes.</p>
      {user && <button className="studio-button secondary" type="button" onClick={() => signOut(operatorAuth()).catch(() => setError("No se pudo cerrar la sesión."))}>Cerrar sesión de APIs</button>}
      <form ref={formRef} onSubmit={submit}>
        <label className="flow-field">Correo electrónico<input autoComplete="username" name="email" type="email" required /></label>
        <label className="flow-field">Contraseña<input autoComplete="current-password" name="password" type="password" required /></label>
        {error && <p className="flow-error-text" role="alert">{error}</p>}
        {notice && <p className="flow-hint" role="status">{notice}</p>}
        <div className="flow-modal-actions">
          <button className="studio-button secondary" disabled={pending} type="button" onClick={resetPassword}>Crear o restablecer contraseña</button>
          <button className="studio-button" disabled={pending} type="submit">Ingresar</button>
        </div>
      </form>
    </Modal>
  );
}
