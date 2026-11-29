const test = require('node:test');
const assert = require('node:assert/strict');

const pricing = require('../lib/pricing');
const invoice = require('../lib/invoice');

function item(id, name, price, qty, hsn, extras) {
  return Object.assign({ id, name, sku: 'SKU-' + id, price, qty, hsn }, extras || {});
}

function order(items, coupon) {
  const billed = pricing.computeTotals(items, coupon || '');
  return {
    id: 1234,
    date: '01/02/2022',
    customer: 'In-memory customer',
    paymentMode: 'cash',
    status: 'completed',
    items,
    coupon: coupon || '',
    subtotal: billed.subtotal,
    discount: billed.discount,
    tax: billed.tax,
    total: billed.total
  };
}

test('CURRENT BEHAVIOUR: checkout uses the HSN rate and applies FLAT50 before GST', () => {
  const items = [item(1, 'Rice', 640, 1, '1006')];
  const checkout = pricing.computeTotals(items, 'FLAT50');

  assert.deepEqual({
    subtotal: checkout.subtotal,
    discount: checkout.discount,
    tax: checkout.tax,
    cgst: checkout.cgst,
    sgst: checkout.sgst,
    total: checkout.total,
    line: checkout.lines[0]
  }, {
    subtotal: 640,
    discount: 50,
    tax: 29.5,
    cgst: 14.75,
    sgst: 14.75,
    total: 619.5,
    line: {
      id: 1,
      name: 'Rice',
      hsn: '1006',
      gstPercent: 5,
      gross: 640,
      discount: 50,
      taxable: 590,
      tax: 29.5,
      net: 619.5
    }
  });
});

test('Invoice uses the same HSN tax slab as checkout', () => {
  const orderData = order([item(1, 'Rice', 640, 1, '1006')]);
  const figures = invoice.computeInvoiceFigures(orderData);

  assert.equal(orderData.tax, 32);
  assert.equal(orderData.total, 672);
  assert.deepEqual({
    invoiceRate: figures.rows[0].gstPercent,
    invoiceTax: figures.tax,
    invoiceCgst: figures.cgst,
    invoiceSgst: figures.sgst,
    invoiceTotal: figures.total
  }, {
    invoiceRate: 5,
    invoiceTax: 32,
    invoiceCgst: 16,
    invoiceSgst: 16,
    invoiceTotal: 672
  });
});

test('Invoice matches the checkout GST breakdown, line totals, discount, and total', () => {
  const items = [
    item(8, 'Rice', 640, 1, '1006'),
    item(9, 'Butter', 400, 1, '0405')
  ];
  const billed = pricing.computeTotals(items, 'FLAT50');
  const orderData = Object.assign(order(items, 'FLAT50'), billed);
  const figures = invoice.computeInvoiceFigures(orderData);

  assert.equal(figures.subtotal, billed.subtotal);
  assert.equal(figures.discount, billed.discount);
  assert.equal(figures.tax, billed.tax);
  assert.equal(figures.cgst, billed.cgst);
  assert.equal(figures.sgst, billed.sgst);
  assert.equal(figures.total, billed.total);
  assert.deepEqual(figures.rows.map((row) => ({ gstPercent: row.gstPercent, line: row.line, lineTax: row.lineTax })),
    billed.lines.map((line) => ({ gstPercent: line.gstPercent, line: line.gross, lineTax: line.tax })));
});

test('Invoice uses the checkout coupon cap and post-discount GST calculation', () => {
  const orderData = order([item(2, 'Dal', 2000, 1, '0713')], 'SAVE10');
  const figures = invoice.computeInvoiceFigures(orderData);

  assert.deepEqual({
    checkoutDiscount: orderData.discount,
    checkoutTax: orderData.tax,
    checkoutTotal: orderData.total,
    invoiceDiscount: figures.discount,
    invoiceTax: figures.tax,
    invoiceTotal: figures.total
  }, {
    checkoutDiscount: 150,
    checkoutTax: 92.5,
    checkoutTotal: 1942.5,
    invoiceDiscount: 150,
    invoiceTax: 92.5,
    invoiceTotal: 1942.5
  });
});

test('Invoice does not apply an expired coupon', () => {
  const orderData = order([item(3, 'Tea', 1500, 1, '0902')]);
  orderData.coupon = 'DIWALI20';
  const figures = invoice.computeInvoiceFigures(orderData);

  assert.equal(orderData.discount, 0);
  assert.equal(figures.discount, 0);
  assert.equal(figures.total, 1770);
});

test('Invoice line rows use checkout GST after coupon allocation', () => {
  const items = [item(4, 'Butter', 400, 1, '0405')];
  const orderData = order(items, 'FLAT50');
  const figures = invoice.computeInvoiceFigures(orderData);

  assert.deepEqual({
    checkoutLineTaxable: pricing.computeTotals(items, 'FLAT50').lines[0].taxable,
    checkoutLineTax: pricing.computeTotals(items, 'FLAT50').lines[0].tax,
    invoiceRowGross: figures.rows[0].line,
    invoiceRowTax: figures.rows[0].lineTax,
    checkoutTotal: orderData.total,
    invoiceTotal: figures.total
  }, {
    checkoutLineTaxable: 350,
    checkoutLineTax: 42,
    invoiceRowGross: 400,
    invoiceRowTax: 42,
    checkoutTotal: 392,
    invoiceTotal: 392
  });
});

test('Invoice uses the same rounded GST and CGST/SGST split as checkout', () => {
  const orderData = order([item(5, 'Rice', 0.1, 1, '1006')]);
  const figures = invoice.computeInvoiceFigures(orderData);

  assert.deepEqual({ checkoutTax: orderData.tax, checkoutCgst: pricing.computeTotals(orderData.items, '').cgst,
    checkoutSgst: pricing.computeTotals(orderData.items, '').sgst,
    invoiceTax: figures.tax, invoiceCgst: figures.cgst, invoiceSgst: figures.sgst },
  { checkoutTax: 0.01, checkoutCgst: 0.01, checkoutSgst: 0,
    invoiceTax: 0.01, invoiceCgst: 0.01, invoiceSgst: 0 });
});

test('CURRENT BEHAVIOUR: invoice renderer shows a warning when its total differs from recorded billed total', () => {
  const orderData = order([item(6, 'Rice', 640, 1, '1006')]);
  orderData.total += 1;
  const html = invoice.render(orderData);

  assert.match(html, /Accountant Reconciliation Notice/);
  assert.match(html, /differs from Order Ledger recorded total/);
});

test('Invoice renderer has no reconciliation warning when its calculation matches checkout', () => {
  const items = [item(7, 'Packaged tea', 100, 1, '0902')];
  const orderData = order(items);
  // Both checkout HSN pricing and invoice fallback are 18% for this line.
  assert.equal(orderData.total, 118);
  assert.doesNotMatch(invoice.render(orderData), /Accountant Reconciliation Notice/);
});

