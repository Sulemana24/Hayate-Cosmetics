import { NextRequest, NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { createHash, randomBytes } from "crypto";
import { adminAuth, adminDb } from "@/lib/firebase-admin";

interface GuestCartItem {
  productId: string;
  quantity: number;
}

interface CreateOrderBody {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  regions: string;
  locality: string;
  country: string;
  cartItems?: GuestCartItem[];
}

export async function POST(request: NextRequest) {
  try {
    // --------------------------------------------------
    // 1. Identify authenticated or guest customer
    // --------------------------------------------------

    const authorization = request.headers.get("authorization");

    let userId: string | null = null;

    if (authorization) {
      if (!authorization.startsWith("Bearer ")) {
        return NextResponse.json(
          { success: false, message: "Invalid authorization header." },
          { status: 401 },
        );
      }

      const idToken = authorization.slice(7);

      try {
        const decodedToken = await adminAuth.verifyIdToken(idToken);
        userId = decodedToken.uid;
      } catch {
        return NextResponse.json(
          { success: false, message: "Invalid or expired session." },
          { status: 401 },
        );
      }
    }

    // --------------------------------------------------
    // 2. Read and validate customer details
    // --------------------------------------------------

    const body = (await request.json()) as CreateOrderBody;

    const {
      firstName,
      lastName,
      email,
      phone,
      address,
      city,
      regions,
      locality,
      country,
    } = body;

    if (
      !firstName?.trim() ||
      !lastName?.trim() ||
      !email?.trim() ||
      !phone?.trim() ||
      !city?.trim() ||
      !regions?.trim() ||
      !locality?.trim()
    ) {
      return NextResponse.json(
        {
          success: false,
          message: "Please complete all required shipping information.",
        },
        { status: 400 },
      );
    }

    const normalizedEmail = email.trim().toLowerCase();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return NextResponse.json(
        { success: false, message: "Please provide a valid email address." },
        { status: 400 },
      );
    }

    // --------------------------------------------------
    // 3. Retrieve the correct cart
    // --------------------------------------------------

    let requestedItems: GuestCartItem[] = [];

    if (userId) {
      // Authenticated customer: trust the server-side cart,
      // not cart information submitted by the browser.

      const cartSnapshot = await adminDb
        .collection("users")
        .doc(userId)
        .collection("cart")
        .get();

      requestedItems = cartSnapshot.docs.map((cartDoc) => {
        const data = cartDoc.data();

        return {
          productId: String(data.productId || ""),
          quantity: Number(data.quantity),
        };
      });
    } else {
      // Guest customer: accept product IDs and quantities only.
      // Prices and product details are retrieved from Firestore.

      if (!Array.isArray(body.cartItems) || body.cartItems.length === 0) {
        return NextResponse.json(
          { success: false, message: "Your cart is empty." },
          { status: 400 },
        );
      }

      if (body.cartItems.length > 50) {
        return NextResponse.json(
          { success: false, message: "Too many items in your cart." },
          { status: 400 },
        );
      }

      requestedItems = body.cartItems;
    }

    if (requestedItems.length === 0) {
      return NextResponse.json(
        { success: false, message: "Your cart is empty." },
        { status: 400 },
      );
    }

    // --------------------------------------------------
    // 4. Validate products, prices and stock
    // --------------------------------------------------

    const cartItems: Array<{
      id: string;
      productId: string;
      name: string;
      imageUrl: string;
      price: number;
      quantity: number;
      total: number;
    }> = [];

    let subtotal = 0;

    const seenProductIds = new Set<string>();

    for (const cartItem of requestedItems) {
      const productId = String(cartItem.productId || "").trim();
      const quantity = Number(cartItem.quantity);

      if (!productId) {
        return NextResponse.json(
          {
            success: false,
            message: "A cart item is missing its product ID.",
          },
          { status: 400 },
        );
      }

      if (seenProductIds.has(productId)) {
        return NextResponse.json(
          {
            success: false,
            message:
              "Your cart contains duplicate products. Please update your cart.",
          },
          { status: 400 },
        );
      }

      seenProductIds.add(productId);

      if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 100) {
        return NextResponse.json(
          {
            success: false,
            message: "Invalid product quantity.",
          },
          { status: 400 },
        );
      }

      const productDoc = await adminDb
        .collection("products")
        .doc(productId)
        .get();

      if (!productDoc.exists) {
        return NextResponse.json(
          {
            success: false,
            message: "A product in your cart no longer exists.",
          },
          { status: 400 },
        );
      }

      const product = productDoc.data();

      if (!product) {
        return NextResponse.json(
          {
            success: false,
            message: "Unable to retrieve product information.",
          },
          { status: 400 },
        );
      }

      const availableQuantity = Number(product.quantity ?? 0);

      if (!Number.isFinite(availableQuantity) || availableQuantity < quantity) {
        return NextResponse.json(
          {
            success: false,
            message: `${product.name || "This product"} does not have enough stock.`,
          },
          { status: 400 },
        );
      }

      const discountedPrice = Number(product.discountedPrice);
      const originalPrice = Number(product.originalPrice);

      let price = 0;

      if (Number.isFinite(discountedPrice) && discountedPrice > 0) {
        price = discountedPrice;
      } else if (Number.isFinite(originalPrice) && originalPrice > 0) {
        price = originalPrice;
      }

      if (!Number.isFinite(price) || price <= 0) {
        return NextResponse.json(
          {
            success: false,
            message: `Invalid price configured for ${product.name || "this product"}.`,
          },
          { status: 400 },
        );
      }

      const itemTotal = price * quantity;

      subtotal += itemTotal;

      cartItems.push({
        id: productId,
        productId,
        name: product.name || "Product",
        imageUrl: product.imageUrl || "",
        price,
        quantity,
        total: itemTotal,
      });
    }

    // --------------------------------------------------
    // 5. Calculate order total
    // --------------------------------------------------

    const shippingFee = 0;
    const tax = 0;
    const totalAmount = subtotal + shippingFee + tax;

    if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
      return NextResponse.json(
        {
          success: false,
          message: "Unable to calculate a valid order total.",
        },
        { status: 400 },
      );
    }

    // --------------------------------------------------
    // 6. Generate secure guest access token
    // --------------------------------------------------

    let guestAccessToken: string | undefined;
    let guestTokenHash: string | undefined;

    if (!userId) {
      guestAccessToken = randomBytes(32).toString("hex");

      guestTokenHash = createHash("sha256")
        .update(guestAccessToken)
        .digest("hex");
    }

    // --------------------------------------------------
    // 7. Create order in the canonical orders collection
    // --------------------------------------------------

    const orderRef = adminDb.collection("orders").doc();

    const orderId = orderRef.id;

    const orderCode = `HAY-${randomBytes(4).toString("hex").toUpperCase()}`;

    const orderData = {
      userId: userId || null,

      customerType: userId ? "registered" : "guest",

      ...(guestTokenHash ? { guestTokenHash } : {}),

      items: cartItems,

      subtotal,
      shippingFee,
      tax,
      totalAmount,

      status: "pending_payment",
      paymentStatus: "pending",
      paymentMethod: "paystack",

      paymentReference: orderId,

      shippingAddress: {
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        address: address?.trim() || "",
        city: city.trim(),
        region: regions.trim(),
        locality: locality.trim(),
        country: country?.trim() || "Ghana",
        phone: phone.trim(),
        email: normalizedEmail,
      },

      customerName: `${firstName.trim()} ${lastName.trim()}`,
      customerEmail: normalizedEmail,
      customerPhone: phone.trim(),

      orderCode,

      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };

    await orderRef.set(orderData);

    // --------------------------------------------------
    // 8. Return order details
    // --------------------------------------------------

    return NextResponse.json({
      success: true,
      orderId,
      orderCode,
      amount: totalAmount,
      currency: "GHS",

      // Only guest customers receive this token.
      ...(guestAccessToken ? { guestAccessToken } : {}),
    });
  } catch (error) {
    console.error("Create order error:", error);

    return NextResponse.json(
      {
        success: false,
        message: "Failed to create order.",
      },
      { status: 500 },
    );
  }
}
