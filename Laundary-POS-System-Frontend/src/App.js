import React from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'react-hot-toast';
import { AuthProvider } from './context/AuthContext';
import Layout from './components/layout/Layout';
import ProtectedRoute, { PublicRoute, AdminRoute, CashierRoute } from './components/ProtectedRoute';

// Pages
import LandingPage from './pages/Landing/LandingPage';
import Login from './pages/Auth/Login';
import Dashboard from './pages/Dashboard';
import Customers from './pages/Customers';
import CustomerDetailsPage from './pages/CustomerDetailsPage';
import CustomerFormPage from './pages/CustomerFormPage';
import Orders from './pages/Orders';
import OrderDetailsPage from './pages/OrderDetailsPage';
import OrderFormPage from './pages/OrderFormPage';
import Services from './pages/Services';
import ServiceDetailsPage from './pages/ServiceDetailsPage';
import ServiceFormPage from './pages/ServiceFormPage';
import Staff from './pages/Staff';
import StaffDetailsPage from './pages/StaffDetailsPage';
import StaffFormPage from './pages/StaffFormPage';
import Users from './pages/Users';
import UserDetailsPage from './pages/UserDetailsPage';
import UserFormPage from './pages/UserFormPage';
import Reports from './pages/Reports';
import OtherItems from './pages/OtherItems';
import Discounts from './pages/Discounts';
import Expenses from './pages/Expenses';
import Calendar from './pages/Calendar';
import PrinterSettings from './pages/PrinterSettings';

// Constants
import { ROUTES } from './constants';

// Create a client
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <Router>
          <div className="App">
            <Routes>
              {/* Public Routes */}
              <Route path="/" element={<LandingPage />} />
              <Route path="/landing" element={<LandingPage />} />
              <Route
                path="/login"
                element={
                  <PublicRoute>
                    <Login />
                  </PublicRoute>
                }
              />

              {/* Protected Routes - Using original paths for compatibility */}
              <Route
                element={
                  <ProtectedRoute>
                    <Layout />
                  </ProtectedRoute>
                }
              >
                {/* Dashboard - accessible by all authenticated users */}
                <Route path="/dashboard" element={<Dashboard />} />

                {/* Customer routes - accessible by admin and cashier */}
                <Route path="/customers" element={<Customers />} />
                <Route path="/customers/new" element={<CustomerFormPage />} />
                <Route path="/customers/edit/:id" element={<CustomerFormPage />} />
                <Route path="/customers/:id" element={<CustomerDetailsPage />} />

                {/* Order routes - accessible by admin and cashier */}
                <Route path="/orders" element={<Orders />} />
                <Route path={ROUTES.CALENDAR} element={<Calendar />} />
                <Route path="/deliveries" element={<Navigate to={ROUTES.CALENDAR} replace />} />
                <Route path="/orders/new" element={<OrderFormPage />} />
                <Route path="/orders/edit/:id" element={<OrderFormPage />} />
                <Route path="/orders/:id" element={<OrderDetailsPage />} />

                {/* Service routes - admin only */}
                <Route
                  path="/services"
                  element={
                    <AdminRoute>
                      <Services />
                    </AdminRoute>
                  }
                />
                <Route
                  path="/services/new"
                  element={
                    <AdminRoute>
                      <ServiceFormPage />
                    </AdminRoute>
                  }
                />
                <Route
                  path="/services/edit/:id"
                  element={
                    <AdminRoute>
                      <ServiceFormPage />
                    </AdminRoute>
                  }
                />
                <Route
                  path="/services/:id"
                  element={
                    <AdminRoute>
                      <ServiceDetailsPage />
                    </AdminRoute>
                  }
                />

                {/* Other items, discounts and expenses - admin only */}
                <Route
                  path={ROUTES.OTHER_ITEMS}
                  element={
                    <AdminRoute>
                      <OtherItems />
                    </AdminRoute>
                  }
                />
                <Route
                  path={ROUTES.DISCOUNTS}
                  element={
                    <AdminRoute>
                      <Discounts />
                    </AdminRoute>
                  }
                />
                <Route
                  path={ROUTES.EXPENSES}
                  element={
                    <AdminRoute>
                      <Expenses />
                    </AdminRoute>
                  }
                />

                {/* Staff routes - admin only */}
                <Route
                  path="/staff"
                  element={
                    <AdminRoute>
                      <Staff />
                    </AdminRoute>
                  }
                />
                <Route
                  path="/staff/new"
                  element={
                    <AdminRoute>
                      <StaffFormPage />
                    </AdminRoute>
                  }
                />
                <Route
                  path="/staff/edit/:id"
                  element={
                    <AdminRoute>
                      <StaffFormPage />
                    </AdminRoute>
                  }
                />
                <Route
                  path="/staff/:id"
                  element={
                    <AdminRoute>
                      <StaffDetailsPage />
                    </AdminRoute>
                  }
                />

                {/* User routes - admin only */}
                <Route
                  path="/users"
                  element={
                    <AdminRoute>
                      <Users />
                    </AdminRoute>
                  }
                />
                <Route
                  path="/users/new"
                  element={
                    <AdminRoute>
                      <UserFormPage />
                    </AdminRoute>
                  }
                />
                <Route
                  path="/users/edit/:id"
                  element={
                    <AdminRoute>
                      <UserFormPage />
                    </AdminRoute>
                  }
                />
                <Route
                  path="/users/:id"
                  element={
                    <AdminRoute>
                      <UserDetailsPage />
                    </AdminRoute>
                  }
                />

                {/* Report routes - accessible by all authenticated users */}
                <Route
                  path="/reports/*"
                  element={<Reports />}
                />

                {/* Receipt printer (per computer) - all authenticated users */}
                <Route path={ROUTES.PRINTER_SETTINGS} element={<PrinterSettings />} />
              </Route>

              {/* Catch all route */}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </div>
        </Router>
        <Toaster
          position="top-right"
          toastOptions={{
            duration: 4000,
            style: {
              background: '#363636',
              color: '#fff',
            },
            success: {
              duration: 3000,
              iconTheme: {
                primary: '#10B981',
                secondary: '#fff',
              },
            },
            error: {
              duration: 5000,
              iconTheme: {
                primary: '#EF4444',
                secondary: '#fff',
              },
            },
          }}
        />
      </AuthProvider>
    </QueryClientProvider>
  );
}

export default App;
