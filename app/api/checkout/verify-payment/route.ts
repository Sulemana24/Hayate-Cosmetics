import { NextRequest, NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminAuth, adminDb } from "@/lib/firebase-admin";

export const runtime = "nodejs";

interface VerifyPaymentBody {
  reference: string;
  orderId: string;
  guestAccessToken?: string;
}

interface PaystackTransactionResponse {
  status: boolean;
  message: string;
  data?: {
    id: number;
    status: string;
    reference: string;
    amount: number;
    currency: string;
    channel: string;
    paid_at?: string;
    transaction_date?: string;
  };
}

interface OrderItem {
  productId: string;
  quantity: number;
}

function hashGuestToken(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

function isValidGuestToken(token: string, storedHash: string): boolean {
  try {
    const suppliedHash = hashGuestToken(token);
    const expectedHash = Buffer.from(storedHash, "hex");

    return (
      expectedHash.length === suppliedHash.length &&
      timingSafeEqual(expectedHash, suppliedHash)
    );
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as VerifyPaymentBody;

    const { reference, orderId, guestAccessToken } = body;

    if (!reference || !orderId) {
      return NextResponse.json(
        {
          success: false,
          message: "Payment reference and order ID are required.",
        },
        { status: 400 },
      );
    }

    const orderRef = adminDb.collection("orders").doc(orderId);
    const initialOrderSnapshot = await orderRef.get();

    if (!initialOrderSnapshot.exists) {
      return NextResponse.json(
        {
          success: false,
          message: "Order not found.",
        },
        { status: 404 },
      );
    }

    const initialOrder = initialOrderSnapshot.data();

    if (!initialOrder) {
      return NextResponse.json(
        {
          success: false,
          message: "Unable to read order.",
        },
        { status: 500 },
      );
    }

    // Authenticate registered customers, or validate guest access.
    const authorization = request.headers.get("authorization");
    let userId: string | null = null;

    if (authorization) {
      if (!authorization.startsWith("Bearer ")) {
        return NextResponse.json(
          {
            success: false,
            message: "Invalid authorization header.",
          },
          { status: 401 },
        );
      }

      const idToken = authorization.slice(7).trim();

      if (!idToken) {
        return NextResponse.json(
          {
            success: false,
            message: "Authentication token is missing.",
          },
          { status: 401 },
        );
      }

      try {
        const decodedToken = await adminAuth.verifyIdToken(idToken);
        userId = decodedToken.uid;
      } catch {
        return NextResponse.json(
          {
            success: false,
            message: "Your session is invalid or has expired.",
          },
          { status: 401 },
        );
      }
    }

    if (userId) {
      if (initialOrder.userId !== userId) {
        return NextResponse.json(
          {
            success: false,
            message: "You are not authorized to verify this order.",
          },
          { status: 403 },
        );
      }
    } else {
      if (
        initialOrder.customerType !== "guest" ||
        initialOrder.userId != null ||
        !guestAccessToken ||
        !initialOrder.guestTokenHash ||
        !isValidGuestToken(guestAccessToken, initialOrder.guestTokenHash)
      ) {
        return NextResponse.json(
          {
            success: false,
            message: "Invalid guest order access.",
          },
          { status: 403 },
        );
      }
    }

    // The order's expected Paystack reference must match the request.
    if (initialOrder.paymentReference !== reference) {
      return NextResponse.json(
        {
          success: false,
          message: "Payment reference does not match this order.",
        },
        { status: 400 },
      );
    }

    // Check whether the order has already been processed.
    if (
      initialOrder.paymentStatus === "paid" ||
      initialOrder.stockDeducted === true
    ) {
      return NextResponse.json({
        success: true,
        message: "Payment has already been verified.",
        orderId,
        reference,
        alreadyVerified: true,
        paymentStatus: "paid",
        status: initialOrder.status,
        requiresAttention: initialOrder.stockDeducted !== true,
      });
    }

    const secretKey = process.env.PAYSTACK_SECRET_KEY;

    if (!secretKey) {
      return NextResponse.json(
        {
          success: false,
          message: "Payment configuration error.",
        },
        { status: 500 },
      );
    }

    // Verify payment directly with Paystack.
    const paystackResponse = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(
        reference,
      )}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${secretKey}`,
          "Content-Type": "application/json",
        },
        cache: "no-store",
      },
    );

    const paystackData =
      (await paystackResponse.json()) as PaystackTransactionResponse;

    if (!paystackResponse.ok || !paystackData.status) {
      return NextResponse.json(
        {
          success: false,
          message:
            paystackData.message || "Unable to verify payment with Paystack.",
        },
        { status: 400 },
      );
    }

    const transactionData = paystackData.data;

    if (!transactionData) {
      return NextResponse.json(
        {
          success: false,
          message: "Paystack returned no transaction data.",
        },
        { status: 400 },
      );
    }

    if (transactionData.reference !== reference) {
      return NextResponse.json(
        {
          success: false,
          message: "Payment reference mismatch.",
        },
        { status: 400 },
      );
    }

    if (transactionData.status !== "success") {
      return NextResponse.json(
        {
          success: false,
          message: `Payment status is ${transactionData.status}.`,
        },
        { status: 400 },
      );
    }

    const expectedAmount = Math.round(Number(initialOrder.totalAmount) * 100);

    const paidAmount = Number(transactionData.amount);

    if (
      !Number.isFinite(expectedAmount) ||
      expectedAmount <= 0 ||
      paidAmount !== expectedAmount
    ) {
      return NextResponse.json(
        {
          success: false,
          message: "The payment amount does not match the order amount.",
        },
        { status: 400 },
      );
    }

    if (transactionData.currency !== "GHS") {
      return NextResponse.json(
        {
          success: false,
          message: "Payment currency does not match the order.",
        },
        { status: 400 },
      );
    }

    // Prepare the product references from the order.
    const orderItems = Array.isArray(initialOrder.items)
      ? (initialOrder.items as OrderItem[])
      : [];

    if (orderItems.length === 0) {
      return NextResponse.json(
        {
          success: false,
          message: "This order contains no valid items.",
        },
        { status: 400 },
      );
    }

    const productRefs = orderItems.map((item) => {
      if (
        !item.productId ||
        !Number.isSafeInteger(Number(item.quantity)) ||
        Number(item.quantity) <= 0
      ) {
        throw new Error("The order contains an invalid product quantity.");
      }

      return adminDb.collection("products").doc(item.productId);
    });

    // Process payment and inventory atomically.
    const result = await adminDb.runTransaction(async (dbTransaction) => {
      const freshOrderSnapshot = await dbTransaction.get(orderRef);

      if (!freshOrderSnapshot.exists) {
        throw new Error("Order no longer exists.");
      }

      const freshOrder = freshOrderSnapshot.data();

      if (!freshOrder) {
        throw new Error("Unable to read the order.");
      }

      // Recheck authorization against the latest order.
      if (userId) {
        if (freshOrder.userId !== userId) {
          throw new Error("You are not authorized to verify this order.");
        }
      } else {
        if (
          freshOrder.customerType !== "guest" ||
          freshOrder.userId != null ||
          !guestAccessToken ||
          !freshOrder.guestTokenHash ||
          !isValidGuestToken(guestAccessToken, freshOrder.guestTokenHash)
        ) {
          throw new Error("Invalid guest order access.");
        }
      }

      if (freshOrder.paymentReference !== reference) {
        throw new Error("Payment reference does not match this order.");
      }

      // A concurrent request may already have completed the transaction.
      if (
        freshOrder.paymentStatus === "paid" ||
        freshOrder.stockDeducted === true
      ) {
        return {
          alreadyVerified: true,
          stockDeducted: freshOrder.stockDeducted === true,
          status: freshOrder.status,
          stockIssue: freshOrder.stockIssue ?? null,
        };
      }

      // Read every product before performing any writes.
      const productSnapshots = await Promise.all(
        productRefs.map((productRef) => dbTransaction.get(productRef)),
      );

      let stockIssue: string | null = null;

      for (let index = 0; index < orderItems.length; index++) {
        const item = orderItems[index];
        const productSnapshot = productSnapshots[index];

        if (!productSnapshot.exists) {
          stockIssue = `Product ${item.productId} no longer exists.`;
          break;
        }

        const product = productSnapshot.data();
        const currentQuantity = Number(product?.quantity ?? 0);
        const requestedQuantity = Number(item.quantity);

        if (
          !Number.isFinite(currentQuantity) ||
          currentQuantity < requestedQuantity
        ) {
          stockIssue = `${
            product?.name || "A product"
          } no longer has enough stock.`;
          break;
        }
      }

      const paymentUpdate = {
        paymentStatus: "paid",
        paymentMethod: "paystack",
        paymentReference: reference,
        paystackTransactionId: transactionData.id,
        paymentChannel: transactionData.channel,
        paidAmount: paidAmount / 100,
        paidAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      };

      // Payment succeeded, but stock is insufficient.
      // Record the payment and flag the order for manual attention.
      if (stockIssue) {
        dbTransaction.update(orderRef, {
          ...paymentUpdate,
          status: "stock_issue",
          stockDeducted: false,
          stockIssue,
        });

        return {
          alreadyVerified: false,
          stockDeducted: false,
          status: "stock_issue",
          stockIssue,
        };
      }

      // All stock is available. Deduct it atomically.
      for (let index = 0; index < orderItems.length; index++) {
        const item = orderItems[index];
        const productSnapshot = productSnapshots[index];
        const product = productSnapshot.data();

        const currentQuantity = Number(product?.quantity ?? 0);
        const newQuantity = currentQuantity - Number(item.quantity);

        dbTransaction.update(productRefs[index], {
          quantity: newQuantity,
          status: newQuantity > 0 ? "In Stock" : "Out of Stock",
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      dbTransaction.update(orderRef, {
        ...paymentUpdate,
        status: "processing",
        stockDeducted: true,
        stockDeductedAt: FieldValue.serverTimestamp(),
        stockIssue: null,
      });

      return {
        alreadyVerified: false,
        stockDeducted: true,
        status: "processing",
        stockIssue: null,
      };
    });

    // Clear the registered customer's cart only after successful processing.
    if (userId) {
      const cartSnapshot = await adminDb
        .collection("users")
        .doc(userId)
        .collection("cart")
        .get();

      if (!cartSnapshot.empty) {
        const batch = adminDb.batch();

        cartSnapshot.docs.forEach((cartDoc) => {
          batch.delete(cartDoc.ref);
        });

        await batch.commit();
      }
    }

    return NextResponse.json({
      success: true,
      message: result.stockIssue
        ? "Payment verified, but the order requires stock attention."
        : "Payment verified successfully.",
      orderId,
      reference,
      paymentStatus: "paid",
      status: result.status,
      amount: paidAmount / 100,
      currency: transactionData.currency,
      alreadyVerified: result.alreadyVerified,
      stockDeducted: result.stockDeducted,
      requiresAttention: Boolean(result.stockIssue),
      stockIssue: result.stockIssue,
    });
  } catch (error) {
    console.error("Payment verification error:", error);

    return NextResponse.json(
      {
        success: false,
        message:
          error instanceof Error
            ? error.message
            : "Payment verification failed.",
      },
      { status: 500 },
    );
  }
}
