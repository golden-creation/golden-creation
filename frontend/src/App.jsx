import { lazy, Suspense, useEffect, useRef } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { useAppStore } from "./context/AppContext";
import { captureReferralFromUrl, initializeRecaptcha } from "./lib/api";
import {
  routeTransitionKey,
  shouldScrollToTopOnLocationChange,
} from "./lib/routeTransitionKey";
import AnnouncementBar from "./components/AnnouncementBar";
import { PageLoader } from "./components/Skeleton";

const About = lazy(() => import("./pages/About"));
const Address = lazy(() => import("./pages/Address"));
const Blog = lazy(() => import("./pages/Blog"));
const BlogDetail = lazy(() => import("./pages/BlogDetail"));
const Cart = lazy(() => import("./pages/ConnectedCart"));
const Checkout = lazy(() => import("./pages/ConnectedCheckout"));
const CheckoutShippingPilot = lazy(() => import("./pages/CheckoutShippingPilot"));
const Home = lazy(() => import("./pages/ConnectedHome"));
const Orders = lazy(() => import("./pages/ConnectedOrders"));
const OrderSuccess = lazy(() => import("./pages/OrderSuccess"));
const ProductDetail = lazy(() => import("./pages/ConnectedProductDetail"));
const TrackOrder = lazy(() => import("./pages/ConnectedTrackOrder"));
const WritingEssentials = lazy(() => import("./pages/WritingEssentials"));
const Brands = lazy(() => import("./pages/Brands"));
const CollectionDetail = lazy(() => import("./pages/CollectionDetail"));
const CorporateOrders = lazy(() => import("./pages/CorporateOrders"));
const BundleShopping = lazy(() => import("./pages/BundleShopping"));
const BundleDetail = lazy(() => import("./pages/BundleDetail"));
const Contact = lazy(() => import("./pages/Contact"));
const Login = lazy(() => import("./pages/Login"));
const Faqs = lazy(() => import("./pages/Faqs"));
const PolicyPage = lazy(() => import("./pages/PolicyPage"));
const Profile = lazy(() => import("./pages/Profile"));
const Wishlist = lazy(() => import("./pages/ConnectedWishlist"));
const AffiliateLanding = lazy(() => import("./pages/AffiliateLanding"));
const AffiliateJoin = lazy(() => import("./pages/AffiliateJoin"));

function ProtectedRoute({ children }) {
  const { currentUser } = useAppStore();
  const location = useLocation();

  if (!currentUser) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  return children;
}

function ScrollToTop() {
  const location = useLocation();
  const previousPathnameRef = useRef(location.pathname);

  useEffect(() => {
    const previousPathname = previousPathnameRef.current;
    previousPathnameRef.current = location.pathname;
    if (!shouldScrollToTopOnLocationChange(previousPathname, location.pathname)) {
      return;
    }
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  }, [location.pathname]);

  return null;
}

function RouteContainer({ children }) {
  const location = useLocation();

  // Pathname-only key: search/hash updates must not remount the storefront tree.
  return (
    <div key={routeTransitionKey(location)} className="route-fade-in">
      {children}
    </div>
  );
}

function ExternalRedirect({ to }) {
  useEffect(() => {
    window.location.href = to;
  }, [to]);

  return <PageLoader />;
}

function App() {
  useEffect(() => {
    initializeRecaptcha();
    void captureReferralFromUrl();
  }, []);

  return (
    <BrowserRouter>
      <ScrollToTop />
      <AnnouncementBar />
      <Suspense fallback={<PageLoader />}>
        <RouteContainer>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/login" element={<Login />} />
            <Route path="/home" element={<Navigate to="/" replace />} />
            <Route path="/writing-essentials" element={<WritingEssentials />} />
            <Route path="/branded-pens" element={<WritingEssentials />} />
            <Route path="/all-products" element={<WritingEssentials />} />
            <Route path="/category/:slug" element={<WritingEssentials />} />
            <Route path="/brands" element={<Brands />} />
            <Route path="/brand/:slug" element={<WritingEssentials />} />
            <Route path="/collections/:slug" element={<CollectionDetail />} />
            <Route path="/product/:id" element={<ProductDetail />} />
            <Route
              path="/cart"
              element={
                <ProtectedRoute>
                  <Cart />
                </ProtectedRoute>
              }
            />
            <Route
              path="/checkout"
              element={
                <ProtectedRoute>
                  <Checkout />
                </ProtectedRoute>
              }
            />
            <Route
              path="/checkout/shipping-pilot"
              element={
                <ProtectedRoute>
                  <CheckoutShippingPilot />
                </ProtectedRoute>
              }
            />
            <Route
              path="/profile"
              element={
                <ProtectedRoute>
                  <Profile />
                </ProtectedRoute>
              }
            />
            <Route
              path="/wishlist"
              element={
                <ProtectedRoute>
                  <Wishlist />
                </ProtectedRoute>
              }
            />
            <Route path="/blog" element={<Blog />} />
            <Route path="/blog/:slug" element={<BlogDetail />} />
            <Route
              path="/orders"
              element={
                <ProtectedRoute>
                  <Orders />
                </ProtectedRoute>
              }
            />
            <Route
              path="/order-success"
              element={
                <ProtectedRoute>
                  <OrderSuccess />
                </ProtectedRoute>
              }
            />
            <Route
              path="/track-order"
              element={
                <ProtectedRoute>
                  <TrackOrder />
                </ProtectedRoute>
              }
            />
            <Route
              path="/address"
              element={
                <ProtectedRoute>
                  <Address />
                </ProtectedRoute>
              }
            />
            <Route path="/about" element={<About />} />
            <Route path="/contact" element={<Contact />} />
            <Route path="/faqs" element={<Faqs />} />
            <Route path="/affiliate" element={<AffiliateLanding />} />
            <Route path="/affiliate/join" element={<AffiliateJoin />} />
            <Route path="/affiliate/login" element={<ExternalRedirect to="https://admin.goldencreation.in/login" />} />
            <Route path="/shipping-policy" element={<PolicyPage type="shipping" />} />
            <Route path="/return-policy" element={<PolicyPage type="returns" />} />
            <Route path="/privacy-policy" element={<PolicyPage type="privacy" />} />
            <Route path="/terms-and-conditions" element={<PolicyPage type="terms" />} />
            <Route path="/bundles" element={<BundleShopping />} />
            <Route path="/bundles/:slug" element={<BundleDetail />} />
            <Route path="/bundle-kits" element={<BundleShopping />} />
            <Route path="/BundleKits" element={<BundleShopping />} />
            <Route path="/corporate-orders" element={<CorporateOrders />} />
            <Route path="/corporate-order" element={<CorporateOrders />} />
          </Routes>
        </RouteContainer>
      </Suspense>
    </BrowserRouter>
  );
}

export default App;
