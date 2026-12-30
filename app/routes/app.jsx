import { Outlet, useLoaderData, useRouteError } from "@remix-run/react";
import { boundary } from "@shopify/shopify-app-remix/server";
import { AppProvider } from "@shopify/shopify-app-remix/react";
import polarisStyles from "@shopify/polaris/build/esm/styles.css?url";
import { authenticate } from "../shopify.server";

// Polaris React styles stay for the Polaris AppProvider wrapper (it also gives the admin
// background colour). Pages themselves use Polaris web components.
export const links = () => [{ rel: "stylesheet", href: polarisStyles }];

// Polaris web components, Polaris 2.x stable channel. AppProvider injects App Bridge first,
// then this script loads, as Shopify's docs recommend. Load no other Polaris bundle.
const POLARIS_WC_URL = "https://cdn.shopify.com/shopifycloud/polaris-2.js";

export const loader = async ({ request }) => {
  await authenticate.admin(request);

  return { apiKey: process.env.SHOPIFY_API_KEY || "" };
};

// A page's clientAction marks a dropped connection with networkError (see app.integrations.jsx).
// Then skip reloading this layout's data too; in every other case keep Remix's default.
export const shouldRevalidate = ({ actionResult, defaultShouldRevalidate }) => {
  if (actionResult?.networkError) return false;
  return defaultShouldRevalidate;
};

export default function App() {
  const { apiKey } = useLoaderData();

  return (
    <AppProvider isEmbeddedApp apiKey={apiKey}>
      <script src={POLARIS_WC_URL} />
      {/* App Bridge navigation. A click emits "shopify:navigate", which AppProvider turns into Remix navigation.
          Four sections, most used first. Sub-pages live under their section's path (/app/reports/...,
          /app/settings/...) so the admin highlights the right item, and each sub-page has a breadcrumb back. */}
      <s-app-nav>
        <s-link href="/app" rel="home">Home</s-link>
        <s-link href="/app/analytics">Surveys</s-link>
        <s-link href="/app/manage">Responses</s-link>
        <s-link href="/app/reports">Analytics</s-link>
        <s-link href="/app/settings">Settings</s-link>
      </s-app-nav>
      <Outlet />
    </AppProvider>
  );
}

// Shopify needs Remix to catch some thrown responses, so that their headers are included in the response.
export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
