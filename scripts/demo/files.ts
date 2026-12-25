import type { FileChange } from "../../src/shared/types/git";
// The demo shop's files: `head` is the committed text of a changed one.
export interface DemoFile {
  now: string;
  head?: string;
}

const totalsHead = `import type { CartLine, Discount, Totals } from "./types";

const TAX_RATE = 0.19;

/** What the cart costs: lines, discounts, shipping and tax. */
export function cartTotals(lines: CartLine[], discounts: Discount[] = []): Totals {
  const subtotal = lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
  const discount = discounts.reduce((sum, entry) => sum + subtotal * entry.percent, 0);
  const shipping = subtotal > 50 ? 0 : 4.9;
  const tax = (subtotal - discount) * TAX_RATE;

  return {
    subtotal,
    discount,
    shipping,
    tax,
    total: subtotal - discount + shipping + tax,
  };
}

export function isEmpty(lines: CartLine[]): boolean {
  return lines.every((line) => line.quantity === 0);
}
`;
const totalsNow = `import type { CartLine, Discount, Totals } from "./types";
import { fromCents, toCents } from "./money";

const TAX_RATE = 0.19;
const FREE_SHIPPING_FROM = 50_00;
const SHIPPING = 4_90;

/** What the cart costs, in whole cents until the very end: lines, discounts, shipping and tax. */
export function cartTotals(lines: CartLine[], discounts: Discount[] = []): Totals {
  const subtotal = lines.reduce((sum, line) => sum + toCents(line.price) * line.quantity, 0);
  const discount = discounts.reduce((sum, entry) => sum + Math.round(subtotal * entry.percent), 0);
  const shipping = subtotal >= FREE_SHIPPING_FROM ? 0 : SHIPPING;
  const tax = Math.round((subtotal - discount) * TAX_RATE);

  return {
    subtotal: fromCents(subtotal),
    discount: fromCents(discount),
    shipping: fromCents(shipping),
    tax: fromCents(tax),
    total: fromCents(subtotal - discount + shipping + tax),
  };
}

export function isEmpty(lines: CartLine[]): boolean {
  return lines.every((line) => line.quantity === 0);
}
`;
const summaryNow = `import { cartTotals } from "./totals";
import { formatPrice } from "../i18n/price";
import type { CartLine, Discount } from "./types";

export function CartSummary({ lines, discounts }: { lines: CartLine[]; discounts: Discount[] }) {
  const totals = cartTotals(lines, discounts);
  return (
    <dl className="cart-summary">
      <dt>Subtotal</dt>
      <dd>{formatPrice(totals.subtotal)}</dd>
      {totals.discount > 0 && (
        <>
          <dt>Discount</dt>
          <dd>-{formatPrice(totals.discount)}</dd>
        </>
      )}
      <dt>Shipping</dt>
      <dd>{totals.shipping === 0 ? "Free" : formatPrice(totals.shipping)}</dd>
      <dt>Total</dt>
      <dd className="cart-total">{formatPrice(totals.total)}</dd>
    </dl>
  );
}
`;
export const FILES: Record<string, DemoFile> = {
  "src/cart/totals.ts": { now: totalsNow, head: totalsHead },
  "src/cart/CartSummary.tsx": {
    now: summaryNow,
    head: summaryNow.replace('{totals.shipping === 0 ? "Free" : formatPrice(totals.shipping)}', "{formatPrice(totals.shipping)}"),
  },
  "src/cart/money.ts": {
    now: `/** Prices are added up in whole cents: 0.1 + 0.2 is no price. */
export function toCents(price: number): number {
  return Math.round(price * 100);
}

export function fromCents(cents: number): number {
  return cents / 100;
}
`,
    head: "",
  },
  "src/cart/totals.test.ts": {
    now: `import { describe, expect, it } from "vitest";
import { cartTotals } from "./totals";

describe("cartTotals", () => {
  it("adds up prices without float dust", () => {
    const totals = cartTotals([{ id: "mug", price: 0.1, quantity: 3 }]);
    expect(totals.subtotal).toBe(0.3);
  });

  it("ships for free from 50.00 on", () => {
    expect(cartTotals([{ id: "lamp", price: 50, quantity: 1 }]).shipping).toBe(0);
  });
});
`,
    head: `import { describe, expect, it } from "vitest";
import { cartTotals } from "./totals";

describe("cartTotals", () => {
  it("ships for free above 50.00", () => {
    expect(cartTotals([{ id: "lamp", price: 51, quantity: 1 }]).shipping).toBe(0);
  });
});
`,
  },
  "src/cart/types.ts": {
    now: `export interface CartLine {
  id: string;
  price: number;
  quantity: number;
}

export interface Discount {
  code: string;
  percent: number;
}

export interface Totals {
  subtotal: number;
  discount: number;
  shipping: number;
  tax: number;
  total: number;
}
`,
  },
  "src/cart/use-cart.ts": {
    now: `import { useSyncExternalStore } from "react";
import { cartStore } from "../lib/store";
import { cartTotals } from "./totals";

export function useCart() {
  const cart = useSyncExternalStore(cartStore.subscribe, cartStore.get);
  return { ...cart, totals: cartTotals(cart.lines, cart.discounts) };
}
`,
  },
  "src/checkout/CheckoutPage.tsx": {
    now: `import { CartSummary } from "../cart/CartSummary";
import { useCart } from "../cart/use-cart";
import { AddressForm } from "./AddressForm";
import { PaymentForm } from "./PaymentForm";

export function CheckoutPage() {
  const { lines, discounts, totals } = useCart();
  return (
    <main className="checkout">
      <AddressForm />
      <PaymentForm amount={totals.total} />
      <CartSummary lines={lines} discounts={discounts} />
    </main>
  );
}
`,
  },
  "src/checkout/AddressForm.tsx": {
    now: `export function AddressForm() {
  return <form className="address-form" />;
}
`,
  },
  "src/checkout/PaymentForm.tsx": {
    now: `import { formatPrice } from "../i18n/price";

export function PaymentForm({ amount }: { amount: number }) {
  return <button className="pay">Pay {formatPrice(amount)}</button>;
}
`,
  },
  "src/i18n/price.ts": {
    now: `const EURO = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" });

export function formatPrice(price: number): string {
  return EURO.format(price);
}
`,
  },
  "src/lib/api.ts": {
    now: `export async function getProducts(query: string) {
  const response = await fetch(\`/api/products?q=\${encodeURIComponent(query)}\`);
  return response.json();
}
`,
  },
  "src/lib/store.ts": {
    now: `import type { CartLine, Discount } from "../cart/types";

interface Cart {
  lines: CartLine[];
  discounts: Discount[];
}

let cart: Cart = { lines: [], discounts: [] };
const listeners = new Set<() => void>();

export const cartStore = {
  get: () => cart,
  set(next: Cart) {
    cart = next;
    listeners.forEach((listener) => listener());
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
`,
  },
  "src/products/ProductCard.tsx": {
    now: `import { formatPrice } from "../i18n/price";

export function ProductCard({ name, price }: { name: string; price: number }) {
  return (
    <article className="product-card">
      <h3>{name}</h3>
      <span>{formatPrice(price)}</span>
    </article>
  );
}
`,
  },
  "src/products/ProductGrid.tsx": {
    now: `import { ProductCard } from "./ProductCard";

export function ProductGrid({ products }: { products: { id: string; name: string; price: number }[] }) {
  return <section className="grid">{products.map((product) => <ProductCard key={product.id} {...product} />)}</section>;
}
`,
  },
  "src/products/search.ts": {
    now: `export function matches(name: string, query: string): boolean {
  return name.toLowerCase().includes(query.trim().toLowerCase());
}
`,
  },
  "src/styles/cart.css": {
    now: `.cart-summary {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 8px 24px;
}

.cart-total {
  font-weight: 600;
}
`,
    head: `.cart-summary {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 8px;
}
`,
  },
  "src/styles/base.css": {
    now: `:root {
  color-scheme: light dark;
  --accent: #0a7cff;
}
`,
  },
  "src/App.tsx": {
    now: `import { CheckoutPage } from "./checkout/CheckoutPage";

export function App() {
  return <CheckoutPage />;
}
`,
  },
  "src/main.tsx": {
    now: `import { createRoot } from "react-dom/client";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(<App />);
`,
  },
  "docs/architecture.md": {
    now: `# Architecture

The shop is a single page app in front of the [Acme API](../README.md).

## Money

Prices arrive as decimals and are **added up in whole cents**. Only the views format them.

| Step     | Unit  | Where          |
| -------- | ----- | -------------- |
| API      | euros | \`lib/api.ts\`   |
| Totals   | cents | \`cart/totals.ts\` |
| Views    | text  | \`i18n/price.ts\`  |

## Checklist for a new page

- Route in \`App.tsx\`
- Styles beside the others in \`styles/\`
- A test for everything that adds up money

\`\`\`ts
formatPrice(cartTotals(lines).total);
\`\`\`
`,
  },
  "docs/deployment.md": { now: "# Deployment\n\nPushing a tag builds the shop and ships it to staging.\n" },
  "public/favicon.svg": { now: '<svg xmlns="http://www.w3.org/2000/svg"/>\n' },
  "public/robots.txt": { now: "User-agent: *\n" },
  ".github/workflows/ci.yml": {
    now: "name: ci\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v5\n      - run: npm ci && npm test\n",
  },
  ".gitignore": { now: "node_modules\ndist\n.env\n" },
  "AGENTS.md": {
    now: "# AGENTS.md\n\nThe Acme shop: Vite, React, TypeScript.\n\n- Money is added up in cents.\n- Every fix comes with a test.\n",
  },
  "README.md": { now: "# Acme Shop\n\nThe storefront of the Acme demo.\n\n```sh\nnpm install\nnpm run dev\n```\n" },
  "index.html": { now: '<!doctype html>\n<div id="root"></div>\n' },
  "package.json": { now: '{\n  "name": "acme-shop",\n  "scripts": {\n    "dev": "vite",\n    "test": "vitest run"\n  }\n}\n' },
  "tet.json": { now: '{\n  "commands": [{ "command": "npm run dev", "name": "Dev server" }]\n}\n' },
  "tsconfig.json": { now: '{\n  "compilerOptions": { "strict": true }\n}\n' },
  "vite.config.ts": { now: 'import { defineConfig } from "vite";\n\nexport default defineConfig({ server: { port: 5173 } });\n' },
};

export const SHOP_CHANGES: FileChange[] = [
  { path: "src/cart/CartSummary.tsx", status: "modified" },
  { path: "src/cart/money.ts", status: "untracked" },
  { path: "src/cart/totals.test.ts", status: "modified" },
  { path: "src/cart/totals.ts", status: "modified" },
  { path: "src/styles/cart.css", status: "modified" },
];
