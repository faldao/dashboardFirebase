import { useEffect, useRef, useState } from "react";

const appId = "28466948196316567";
const configurationId = "1459842968985465";
const metaOrigins = new Set(["https://www.facebook.com", "https://web.facebook.com"]);

export default function WhatsAppConnection() {
  const [sdk, setSdk] = useState(null);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("Cargando conexión con Meta…");
  const attempt = useRef(null);

  useEffect(() => {
    let active = true;
    const script = document.createElement("script");
    const unavailable = () => {
      if (active) setStatus("No se pudo cargar Meta. Recargá la página para reintentar.");
    };
    script.src = "https://connect.facebook.net/es_LA/sdk.js";
    script.async = true;
    script.onerror = unavailable;
    function initialize() {
      if (!active) return;
      if (!window.FB?.login) {
        unavailable();
        return;
      }
      window.FB.init({ appId, version: "v25.0", xfbml: false });
      setSdk(window.FB);
      setStatus("");
    }
    if (window.FB?.login) {
      initialize();
    } else {
      script.onload = initialize;
      document.head.append(script);
    }
    return () => {
      active = false;
      attempt.current = null;
      script.remove();
    };
  }, []);

  useEffect(() => {
    function receiveSignup(event) {
      if (!attempt.current || !metaOrigins.has(event.origin)) return;
      let message;
      try {
        message = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }
      if (message?.type !== "WA_EMBEDDED_SIGNUP") return;
      if (message.event === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING") {
        setStatus("Meta informó que finalizó el alta por coexistencia. Falta activar el número en el backend del bot.");
      } else if (message.event === "CANCEL" || message.event === "ERROR") {
        setStatus(message.event === "CANCEL" ? "El registro se canceló." : "Meta no pudo completar el registro. Revisá el mensaje de la ventana de Meta.");
      }
    }
    window.addEventListener("message", receiveSignup);
    return () => window.removeEventListener("message", receiveSignup);
  }, []);

  function connect() {
    if (!sdk || pending) return;
    const current = {};
    attempt.current = current;
    setPending(true);
    setStatus("Completá la autorización en la ventana de Meta.");
    try {
      sdk.login((response) => {
        if (attempt.current !== current) return;
        setPending(false);
        setStatus((previous) => {
          if (previous !== "Completá la autorización en la ventana de Meta.") return previous;
          return response?.authResponse?.code
            ? "Meta autorizó el acceso. Falta activar el número en el backend del bot."
            : "Meta no devolvió una autorización. Si se bloqueó la ventana emergente, permitila y volvé a intentar.";
        });
      }, {
        config_id: configurationId,
        response_type: "code",
        override_default_response_type: true,
        extras: { setup: {}, featureType: "whatsapp_business_app_onboarding" },
      });
    } catch {
      attempt.current = null;
      setPending(false);
      setStatus("No se pudo abrir el registro de Meta. Volvé a intentar.");
    }
  }

  return (
    <section className="studio-panel studio-whatsapp" aria-labelledby="whatsapp-connect">
      <h2 id="whatsapp-connect">Conectar WhatsApp Business</h2>
      <p>En Meta, elegí conectar tu cuenta existente e ingresá el número de Urbana Suites terminado en 7422.</p>
      <button type="button" className="studio-button secondary" onClick={connect} disabled={!sdk || pending}>
        Conectar WhatsApp Business
      </button>
      {status && <p role="status">{status}</p>}
    </section>
  );
}
