// CekHarga ID — Lightweight Tokopedia GraphQL Health Check (Node.js 20+ native fetch)

const ENDPOINT = "https://gql.tokopedia.com/graphql/SearchProductV5Query";
const TEST_QUERY = "Anker Soundcore R50i";

const GQL_QUERY = `
  query SearchProductV5Query($params: String!) {
    searchProductV5(params: $params) {
      data {
        products {
          id
          name
          url
          price {
            text
            number
          }
          shop {
            name
            city
            tier
          }
        }
      }
    }
  }
`;

async function main() {
  const params = new URLSearchParams({
    device: "desktop",
    l_name: "sre",
    ob: "3",
    page: "1",
    q: TEST_QUERY,
    rows: "10",
    safe_search: "false",
    source: "search",
    st: "product",
    start: "0"
  }).toString();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);

  let res;
  try {
    res = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Origin": "https://www.tokopedia.com",
        "Referer": "https://www.tokopedia.com/",
        "x-source": "tokopedia-lite",
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
      },
      body: JSON.stringify([
        {
          operationName: "SearchProductV5Query",
          variables: { params },
          query: GQL_QUERY
        }
      ]),
      signal: controller.signal
    });
  } catch (err) {
    console.error(`FAIL: Network/timeout error calling Tokopedia GraphQL: ${err?.message || err}`);
    process.exit(1);
  } finally {
    clearTimeout(timer);
  }

  if (res.status !== 200) {
    console.error(`FAIL: Expected HTTP 200, got HTTP ${res.status}`);
    process.exit(1);
  }

  let payload;
  try {
    payload = await res.json();
  } catch (err) {
    console.error(`FAIL: Invalid JSON response: ${err?.message || err}`);
    process.exit(1);
  }

  const root = Array.isArray(payload) ? payload[0] : payload;
  const products = root?.data?.searchProductV5?.data?.products;

  if (!Array.isArray(products)) {
    console.error("FAIL: Missing data.searchProductV5.data.products array in GraphQL response.");
    process.exit(1);
  }

  const validProducts = products.filter(
    (p) =>
      Boolean(p?.name) &&
      Boolean(p?.price?.number || p?.price?.text) &&
      Boolean(p?.shop?.name) &&
      Boolean(p?.url)
  );

  if (validProducts.length < 3) {
    console.error(`FAIL: Expected >= 3 valid products, got ${validProducts.length} (raw=${products.length}).`);
    process.exit(1);
  }

  console.log(`PASS: Tokopedia SearchProductV5Query healthy (${validProducts.length} valid products).`);
}

main();
