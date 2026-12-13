// Only the fixture HTML is synthetic. Let the browser fetch modules and styles
// directly from Vite so Playwright doesn't proxy every request through route.fetch.
export async function openFixture(page, html, query = "") {
  const origin = process.env.CONTRACT_ORIGIN;
  const fixture = `${origin}/${query}`;
  await page.route(url => url.origin !== origin && url.protocol !== "blob:", route => route.abort());
  await page.route(fixture, route => route.fulfill({ contentType: "text/html", body: html }));
  await page.goto(fixture);
}
