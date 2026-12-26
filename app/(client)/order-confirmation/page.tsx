"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  FiCheckCircle,
  FiAlertCircle,
  FiPackage,
  FiMapPin,
  FiCalendar,
  FiArrowLeft,
  FiShoppingBag,
  FiLoader,
} from "react-icons/fi";

interface OrderItem {
  productId?: string;
  name: string;
  imageUrl?: string;
  price: number;
  quantity: number;
}

interface ShippingAddress {
  fullName?: string;
  name?: string;
  address?: string;
  street?: string;
  city?: string;
  locality?: string;
  region?: string;
  state?: string;
  country?: string;
  phone?: string;
}

interface GuestOrder {
  orderId: string;
  orderCode: string;
  customerName?: string;
  customerEmail?: string;
  customerPhone?: string;
  items: OrderItem[];
  subtotal: number;
  shippingFee: number;
  tax: number;
  totalAmount: number;
  currency?: string;
  status: string;
  paymentStatus: string;
  paymentMethod?: string;
  shippingAddress?: ShippingAddress | string;
  createdAt?: unknown;
}

const formatMoney = (amount: number) =>
  new Intl.NumberFormat("en-GH", {
    style: "currency",
    currency: "GHS",
  }).format(Number(amount) || 0);

function formatDate(value: unknown) {
  if (!value) return "Not available";

  let date: Date;

  if (typeof value === "object" && value !== null && "_seconds" in value) {
    date = new Date(Number((value as { _seconds: number })._seconds) * 1000);
  } else if (
    typeof value === "object" &&
    value !== null &&
    "seconds" in value
  ) {
    date = new Date(Number((value as { seconds: number }).seconds) * 1000);
  } else {
    date = new Date(value as string);
  }

  if (Number.isNaN(date.getTime())) return "Not available";

  return date.toLocaleDateString("en-GH", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function formatStatus(status?: string) {
  if (!status) return "Pending";

  return status
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export default function OrderConfirmationPage() {
  const [order, setOrder] = useState<GuestOrder | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;

    async function fetchOrder() {
      try {
        const params = new URLSearchParams(window.location.search);
        const orderId = params.get("orderId");

        if (!orderId) {
          throw new Error("No order reference was provided.");
        }

        const guestAccessToken = sessionStorage.getItem(
          `ama-x-guest-order-${orderId}`,
        );

        if (!guestAccessToken) {
          throw new Error(
            "Your guest order access details are unavailable in this browser session. Please contact our support team with your order reference.",
          );
        }

        const response = await fetch("/api/checkout/guest-order", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            orderId,
            guestAccessToken,
          }),
        });

        const data = await response.json();

        if (!response.ok || !data.success) {
          throw new Error(
            data.message || data.error || "We could not retrieve your order.",
          );
        }

        const orderData = data.order ?? data;

        if (!cancelled) {
          setOrder(orderData as GuestOrder);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "Something went wrong while retrieving your order.",
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    fetchOrder();

    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) {
    return (
      <main className="min-h-screen bg-gray-50 flex items-center justify-center px-4">
        <div className="text-center">
          <FiLoader className="mx-auto h-10 w-10 animate-spin text-yellow-500" />
          <p className="mt-4 text-gray-600">Retrieving your order details...</p>
        </div>
      </main>
    );
  }

  if (error || !order) {
    return (
      <main className="min-h-screen bg-gray-50 px-4 py-16 flex items-center justify-center">
        <div className="w-full max-w-lg rounded-2xl bg-white p-8 text-center shadow-sm">
          <FiAlertCircle className="mx-auto h-14 w-14 text-red-500" />

          <h1 className="mt-5 text-2xl font-bold text-gray-900">
            Unable to retrieve your order
          </h1>

          <p className="mt-3 text-sm leading-6 text-gray-600">
            {error || "Your order details could not be found."}
          </p>

          <Link
            href="/shop"
            className="mt-7 inline-flex items-center justify-center gap-2 rounded-lg bg-yellow-400 px-6 py-3 font-semibold text-gray-900 transition hover:bg-yellow-500"
          >
            <FiArrowLeft />
            Continue Shopping
          </Link>
        </div>
      </main>
    );
  }

  const address =
    typeof order.shippingAddress === "string"
      ? order.shippingAddress
      : [
          order.shippingAddress?.address || order.shippingAddress?.street,
          order.shippingAddress?.locality,
          order.shippingAddress?.city,
          order.shippingAddress?.region || order.shippingAddress?.state,
          order.shippingAddress?.country,
        ]
          .filter(Boolean)
          .join(", ");

  const isPaid = order.paymentStatus?.toLowerCase() === "paid";
  const needsAttention = order.status?.toLowerCase() === "stock_issue";

  return (
    <main className="min-h-screen bg-gray-50 px-4 py-10 sm:py-16">
      <div className="mx-auto max-w-4xl">
        {/* Confirmation Header */}
        <div className="text-center">
          {isPaid ? (
            <FiCheckCircle className="mx-auto h-16 w-16 text-green-500" />
          ) : (
            <FiPackage className="mx-auto h-16 w-16 text-yellow-500" />
          )}

          <h1 className="mt-5 text-3xl font-bold text-gray-900">
            {isPaid
              ? "Thank you for your order!"
              : "Your order has been received"}
          </h1>

          <p className="mt-3 text-gray-600">
            {isPaid
              ? "Your payment was successful. We appreciate your purchase."
              : "Your order has been created. Please check the payment status below."}
          </p>

          <p className="mt-2 text-sm text-gray-500">
            Order reference:{" "}
            <span className="font-semibold text-gray-900">
              {order.orderCode || order.orderId}
            </span>
          </p>
        </div>

        {/* Stock Attention */}
        {needsAttention && (
          <div className="mt-8 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            Your payment was received, but an item requires stock confirmation.
            Our team will review your order and contact you.
          </div>
        )}

        {/* Order Details */}
        <div className="mt-10 grid gap-6 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            {/* Items */}
            <section className="rounded-2xl bg-white p-6 shadow-sm">
              <h2 className="flex items-center gap-2 text-lg font-bold text-gray-900">
                <FiShoppingBag />
                Order Items
              </h2>

              <div className="mt-5 divide-y divide-gray-100">
                {order.items?.map((item, index) => (
                  <div
                    key={item.productId || index}
                    className="flex items-center gap-4 py-4"
                  >
                    <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-gray-100">
                      {item.imageUrl ? (
                        <img
                          src={item.imageUrl}
                          alt={item.name}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full items-center justify-center text-gray-400">
                          <FiPackage size={24} />
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <h3 className="truncate font-semibold text-gray-900">
                        {item.name}
                      </h3>
                      <p className="mt-1 text-sm text-gray-500">
                        Quantity: {item.quantity}
                      </p>
                    </div>

                    <p className="shrink-0 font-semibold text-gray-900">
                      {formatMoney(Number(item.price) * Number(item.quantity))}
                    </p>
                  </div>
                ))}
              </div>
            </section>

            {/* Delivery Address */}
            <section className="rounded-2xl bg-white p-6 shadow-sm">
              <h2 className="flex items-center gap-2 text-lg font-bold text-gray-900">
                <FiMapPin />
                Delivery Information
              </h2>

              <div className="mt-4 space-y-2 text-sm text-gray-600">
                <p className="font-semibold text-gray-900">
                  {order.customerName || "Customer"}
                </p>

                {order.customerEmail && <p>{order.customerEmail}</p>}

                {order.customerPhone && <p>{order.customerPhone}</p>}

                {address && <p>{address}</p>}
              </div>
            </section>
          </div>

          {/* Summary */}
          <aside className="h-fit rounded-2xl bg-white p-6 shadow-sm">
            <h2 className="text-lg font-bold text-gray-900">Order Summary</h2>

            <div className="mt-5 space-y-4 text-sm">
              <div className="flex justify-between text-gray-600">
                <span>Subtotal</span>
                <span>{formatMoney(order.subtotal)}</span>
              </div>

              <div className="flex justify-between text-gray-600">
                <span>Shipping</span>
                <span>{formatMoney(order.shippingFee)}</span>
              </div>

              <div className="flex justify-between text-gray-600">
                <span>Tax</span>
                <span>{formatMoney(order.tax)}</span>
              </div>

              <div className="border-t border-gray-200 pt-4">
                <div className="flex justify-between text-base font-bold text-gray-900">
                  <span>Total</span>
                  <span>{formatMoney(order.totalAmount)}</span>
                </div>
              </div>
            </div>

            <div className="mt-6 space-y-4 border-t border-gray-100 pt-5 text-sm">
              <div className="flex items-center justify-between gap-3">
                <span className="text-gray-500">Payment</span>
                <span
                  className={`rounded-full px-3 py-1 text-xs font-semibold ${
                    isPaid
                      ? "bg-green-100 text-green-700"
                      : "bg-yellow-100 text-yellow-700"
                  }`}
                >
                  {formatStatus(order.paymentStatus)}
                </span>
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-gray-500">Order status</span>
                <span className="font-medium text-gray-900">
                  {formatStatus(order.status)}
                </span>
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2 text-gray-500">
                  <FiCalendar />
                  Order date
                </span>
                <span className="text-right text-gray-900">
                  {formatDate(order.createdAt)}
                </span>
              </div>
            </div>
          </aside>
        </div>

        {/* Actions */}
        <div className="mt-10 flex flex-col items-center justify-center gap-4 sm:flex-row">
          <Link
            href="/shop"
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-yellow-400 px-7 py-3 font-semibold text-gray-900 transition hover:bg-yellow-500 sm:w-auto"
          >
            <FiShoppingBag />
            Continue Shopping
          </Link>

          <Link
            href="/"
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-7 py-3 font-semibold text-gray-700 transition hover:bg-gray-100 sm:w-auto"
          >
            Back to Home
          </Link>
        </div>

        <p className="mt-8 text-center text-sm text-gray-500">
          Need help with your order? Please contact our customer support team
          and provide your order reference.
        </p>
      </div>
    </main>
  );
}
