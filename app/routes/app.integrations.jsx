// /app/integrations moved to /app/settings/integrations when the app navigation was grouped into Analytics and Settings.
// Old links and bookmarks keep working: the query string (shop, host, lang...) is kept.
import { redirect } from "@remix-run/node";

export const loader = ({ request }) => {
  const url = new URL(request.url);
  url.searchParams.delete("_data"); // Remix data-request marker: never carry it to the new page
  return redirect(`/app/settings/integrations${url.search}`);
};
