import React from "react";
import { Link } from "react-router-dom";
import Footer from "../components/Footer";
import Navbar from "../components/Navbar";
import { useCheckoutShippingPolicyCopy } from "../lib/useCheckoutShippingPolicyCopy.js";

const policyContent = {
  shipping: {
    eyebrow: "Shipping Policy",
    title: "Shipping Policy",
    intro:
      "We pack stationery, office supplies, and gifting items carefully so your order reaches you in good condition and on time.",
    sections: [
      {
        title: "Order Processing",
        items: [
          "Orders are usually processed within 1-2 business days after payment confirmation.",
          "Orders placed on Sundays or public holidays are processed on the next business day.",
          "If an item needs extra verification or packing time, our team may contact you before dispatch.",
        ],
      },
      {
        title: "Delivery Timelines",
        items: [
          "Standard delivery usually takes 3-7 business days depending on the delivery location.",
          "Remote locations may take longer based on courier availability.",
          "Delivery updates are shared through the contact details provided during checkout.",
        ],
      },
      {
        title: "Shipping Charges",
        items: [],
      },
    ],
  },
  returns: {
    eyebrow: "Return Policy",
    title: "Return Policy",
    intro:
      "We want your Golden Creation order to feel right. If something arrives damaged, incorrect, or incomplete, let us know quickly so we can help.",
    sections: [
      {
        title: "Return Window",
        items: [
          "Return requests should be raised within 7 days of delivery.",
          "Products must be unused, undamaged, and returned with original packaging where possible.",
          "Opened consumables, customized products, and clearance items may not be eligible for return unless defective.",
        ],
      },
      {
        title: "Damaged or Wrong Items",
        items: [
          "Share order details and clear photos of the product and package.",
          "After verification, we may arrange replacement, store credit, or refund as applicable.",
        ],
      },
      {
        title: "Refunds",
        items: [
          "Approved refunds are processed to the original payment method or as store credit.",
          "Refund timelines may vary based on bank or payment provider processing.",
        ],
      },
    ],
  },
  privacy: {
    eyebrow: "Privacy Policy",
    title: "Privacy Policy",
    intro:
      "Your privacy matters to us. This page explains how Golden Creation handles customer information used for shopping, delivery, and support.",
    sections: [
      {
        title: "Information We Collect",
        items: [
          "We collect details such as name, email, phone number, delivery address, and order history.",
          "Payment details are handled through secure payment providers and are not stored as full card data by Golden Creation.",
          "We may use basic analytics to understand site performance and shopping experience.",
        ],
      },
      {
        title: "How We Use Information",
        items: [
          "To process orders, delivery, returns, support requests, and account access.",
          "To send order updates, service messages, and relevant offers when permitted.",
          "To improve our catalog, website experience, and customer support.",
        ],
      },
      {
        title: "Data Care",
        items: [
          "We do not sell customer personal information.",
          "Customer details are shared only with service providers needed for delivery, payments, support, or legal compliance.",
        ],
      },
    ],
  },
  terms: {
    eyebrow: "Terms & Conditions",
    title: "Terms & Conditions",
    intro:
      "These terms guide purchases and use of the Golden Creation storefront. By using the website, you agree to shop responsibly and provide accurate information.",
    sections: [
      {
        title: "Product Information",
        items: [
          "We aim to keep product details, pricing, and availability accurate.",
          "Images may vary slightly from the delivered product due to lighting, packaging updates, or screen settings.",
          "Golden Creation may update pricing, offers, and product availability without prior notice.",
        ],
      },
      {
        title: "Orders and Payments",
        items: [
          "Orders are confirmed after successful payment or accepted checkout details.",
          "We may cancel orders affected by stock issues, pricing errors, suspicious activity, or delivery restrictions.",
        ],
      },
      {
        title: "Website Use",
        items: [
          "Do not misuse the website, copy content without permission, or attempt unauthorized access.",
          "Disputes are handled according to applicable laws and the policies displayed on this site.",
        ],
      },
    ],
  },
};

function PolicyPage({ type }) {
  const { shippingCharges } = useCheckoutShippingPolicyCopy();
  const baseContent = policyContent[type] || policyContent.shipping;
  const content =
    type === "shipping" || !type
      ? {
          ...baseContent,
          sections: baseContent.sections.map((section) =>
            section.title === "Shipping Charges" ? { ...section, items: shippingCharges } : section
          ),
        }
      : baseContent;

  return (
    <div className="min-h-screen bg-[#93c57287]">
      <Navbar />
      <main className="mx-auto max-w-5xl px-4 py-10 md:px-8 md:py-14">
        <div className="rounded-3xl bg-white p-6 shadow-sm md:p-10">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#1B332F]">
            {content.eyebrow}
          </p>
          <h1 className="mt-3 text-3xl font-bold text-[#242414] md:text-4xl">
            {content.title}
          </h1>
          <p className="mt-4 max-w-3xl text-sm leading-7 text-gray-600 md:text-base">
            {content.intro}
          </p>

          <div className="mt-8 space-y-6">
            {content.sections.map((section) => (
              <section key={section.title} className="rounded-2xl border border-gray-100 bg-[#93c57287] p-5">
                <h2 className="text-lg font-semibold text-[#242414]">{section.title}</h2>
                <ul className="mt-3 space-y-2 text-sm leading-6 text-gray-600">
                  {section.items.map((item) => (
                    <li key={item} className="flex gap-3">
                      <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#1B332F]" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>

          <div className="mt-8 rounded-2xl border border-[#E8DDBF] bg-[#93C57287] p-5">
            <p className="text-sm font-semibold text-[#242414]">Need help with an order?</p>
            <p className="mt-1 text-sm text-[#5F5A44]">
              Contact our support team with your order ID and we will help you with the next step.
            </p>
            <Link
              to="/contact"
              className="mt-4 inline-flex rounded-full bg-[#1B332F] px-5 py-2 text-sm font-semibold text-white transition hover:bg-[#142621]"
            >
              Contact Us
            </Link>
          </div>
        </div>
      </main>
      <Footer />
    </div>
  );
}

export default PolicyPage;
