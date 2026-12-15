import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App.js";
import WeaponBalanceApp from "./tools/weapon-balance/WeaponBalanceApp.js";
import "./styles.css";

const isWeaponBalanceRoute = window.location.pathname.replace(/\/+$/, "") === "/weapon-balance";
const RootApp = isWeaponBalanceRoute ? WeaponBalanceApp : App;

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <RootApp />
  </React.StrictMode>
);
