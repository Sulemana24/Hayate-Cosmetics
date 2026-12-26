import { NextRequest, NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { adminDb } from "@/lib/firebase-admin";

export const runtime = "nodejs";

function hashToken(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

function safeCompareTokens(token: string, storedHash: string): boolean {
  try {
    const suppliedHash = hashToken(token);
    const expectedHash = Buffer.from(storedHash, "hex");

    if (suppliedHash.length !== expectedHash.length) {
      return false;
    }

    return timingSafeEqual(suppliedHash, expectedHash);
  } catch {
    return false;
  }
}

function serializeTimestamp(value: unknown): string | null {
  if (
    value &&
    typeof value === "object" &&
    "toDate" in value &&
    typeof value.toDate === "function"
  ) {
    return value.toDate().toISOString();
  }

  return null;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    const orderId = typeof body.orderId === "string" ? body.orderId.trim() : "";

    const guestAccessToken =
      typeof body.guestAccessToken === "string"
        ? body.guestAccessToken.trim()
        : "";

    if (!orderId || !guestAccessToken) {
      return NextResponse.json(
        { success: false, message: "Order ID and access token are required." },
        { status: 400 },
      );
    }

    if (orderId.length > 150 || guestAccessToken.length > 256) {
      return NextResponse.json(
        { success: false, message: "Invalid order credentials." },
        { status: 400 },
      );
    }

    const orderRef = adminDb.collection("orders").doc(orderId);
    const orderSnapshot = await orderRef.get();

    if (!orderSnapshot.exists) {
      return NextResponse.json(
        { success: false, message: "Order not found." },
        { status: 404 },
      );
    }

    const order = orderSnapshot.data();

    if (
      !order ||
      order.customerType !== "guest" ||
      !order.guestTokenHash ||
      !safeCompareTokens(guestAccessToken, order.guestTokenHash)
    ) {
      return NextResponse.json(
        { success: false, message: "Invalid order credentials." },
        { status: 403 },
      );
    }

    // Return only information needed by the guest order confirmation page.
    const safeOrder = {
      orderId: orderSnapshot.id,
      orderCode: order.orderCode ?? orderSnapshot.id,
      customerName: order.customerName ?? "",
      customerEmail: order.customerEmail ?? "",
      customerPhone: order.customerPhone ?? "",
      items: Array.isArray(order.items) ? order.items : [],
      subtotal: order.subtotal ?? 0,
      shippingFee: order.shippingFee ?? 0,
      tax: order.tax ?? 0,
      totalAmount: order.totalAmount ?? 0,
      currency: order.currency ?? "GHS",
      status: order.status ?? "pending_payment",
      paymentStatus: order.paymentStatus ?? "pending",
      paymentMethod: order.paymentMethod ?? "paystack",
      shippingAddress: order.shippingAddress ?? {},
      createdAt: serializeTimestamp(order.createdAt),
      updatedAt: serializeTimestamp(order.updatedAt),
    };

    return NextResponse.json({
      success: true,
      order: safeOrder,
    });
  } catch (error) {
    console.error("Guest order lookup error:", error);

    return NextResponse.json(
      {
        success: false,
        message: "Unable to retrieve your order. Please try again.",
      },
      { status: 500 },
    );
  }
}
