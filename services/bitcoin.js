const currencies = {
  "$ USD": "usd",
  "€ EUR": "eur",
  "£ GBP": "gbp",
  "₹ INR": "inr",
  "¥ JPY": "jpy",
  "A$ AUD": "aud",
  "C$ CAD": "cad",
  CHF: "chf",
  "¥ CNY": "cny",
  "HK$ HKD": "hkd",
  "S$ SGD": "sgd",
};

const cacheDurationMs = 60 * 1000;
let cachedRates;
let ratesRequest;

async function getBitcoinRates() {
  if (cachedRates && cachedRates.expiresAt > Date.now()) {
    return cachedRates.rates;
  }

  if (!ratesRequest) {
    const fiatCurrencies = [...new Set(Object.values(currencies))].join(",");
    const url = new URL("https://api.coingecko.com/api/v3/simple/price");
    url.searchParams.set("ids", "bitcoin");
    url.searchParams.set("vs_currencies", fiatCurrencies);

    ratesRequest = (async () => {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) {
        throw new Error(`Bitcoin price request failed with status ${response.status}.`);
      }

      const data = await response.json();
      const prices = data && data.bitcoin;
      const rates = {};

      for (const code of Object.values(currencies)) {
        const price = prices && prices[code];
        if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) {
          throw new Error(`Bitcoin price response did not contain a valid ${code.toUpperCase()} rate.`);
        }
        rates[code] = price;
      }

      cachedRates = { rates, expiresAt: Date.now() + cacheDurationMs };
      return rates;
    })();
  }

  try {
    return await ratesRequest;
  } finally {
    ratesRequest = undefined;
  }
}

async function convertToBtc(amount, currency) {
  const currencyCode = currencies[currency];
  if (!currencyCode) {
    throw new Error(`Unsupported account currency: ${currency}.`);
  }

  const fiatAmount = Number(amount);
  if (!Number.isFinite(fiatAmount)) {
    throw new TypeError("Account balance must be a finite number.");
  }

  const rates = await getBitcoinRates();
  return (fiatAmount / rates[currencyCode]).toFixed(8);
}

module.exports = { convertToBtc };
