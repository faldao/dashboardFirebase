import React from "react";
import ReactDOM from "react-dom/client";
import { createBrowserRouter, Navigate, RouterProvider, useParams } from "react-router-dom";
import StudioShell, { DevelopmentShell } from "./studio/StudioShell";
import { lazy, Suspense } from 'react';
import PromptsPage from "./studio/PromptsPage";
import AgentsPage, { AgentWhatsAppPage } from "./studio/AgentsPage";
import { AgentWorkspaceProvider, agentPath } from "./studio/AgentWorkspace";
import AgentSimulator from "./studio/AgentSimulator";
import FlowsPage from "./studio/FlowsPage";
import ApisPage from "./studio/ApiLibrary";
import MobileSimulator from "./studio/MobileSimulator";
import ConversationsPage from "./studio/ConversationsPage";

function AgentHome() { const { agentId } = useParams(); return <Navigate to={agentPath(agentId)} replace />; }
const DevelopmentPage=lazy(()=>import('./studio/DevelopmentPage'));
const router = createBrowserRouter([
  { path: "/simular", element: <MobileSimulator /> },
  { path: "/simular/:testId", element: <MobileSimulator /> },
  { path: "/agentes", element: <AgentsPage /> },
  { path: '/desarrollo', element:<DevelopmentShell />, children:[{index:true,element:<Suspense fallback={<p role="status">Cargando Desarrollo…</p>}><DevelopmentPage /></Suspense>}] },
  { path: "/agentes/:agentId", element: <AgentWorkspaceProvider><StudioShell /></AgentWorkspaceProvider>, children: [
    { index: true, element: <AgentHome /> },
    { path: "prompts", element: <PromptsPage /> },
    { path: "prompts/:promptId", element: <PromptsPage /> },
    { path: "whatsapp", element: <AgentWhatsAppPage /> },
    { path: "conversaciones", element: <ConversationsPage /> },
    { path: "flujos/:flowId?", element: <FlowsPage /> },
    { path: "apis", element: <ApisPage /> },
    { path: "probar", element: <AgentSimulator /> },
    { path: "*", element: <AgentHome /> },
  ] },
  { path: "*", element: <Navigate to="/agentes" replace /> },
]);

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode><RouterProvider router={router} /></React.StrictMode>,
);
