// RegisterPage.jsx — Create a new patient account
// ============================================================
// Simple registration form — name, email, password.
// On success, the backend gives us a Health ID.
// ============================================================

import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import api from '../../api'
import { BackButton } from '../../components/BackButton/BackButton'
import { getPendingAuthRedirect } from '../../utils/authRedirect'
import './RegisterPage.css'

export function RegisterPage({ login }) {
  const [searchParams] = useSearchParams();
  const redirectTarget = getPendingAuthRedirect(searchParams.get('redirect'));

  // Form field states
  const [name,            setName]            = useState('');
  const [email,           setEmail]           = useState('');
  const [password,        setPassword]        = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  // UI states
  const [loading,  setLoading]  = useState(false);
  const [error,    setError]    = useState('');
  const [success,  setSuccess]  = useState('');

  const navigate = useNavigate(); // Used to redirect after registration

  // handleRegister() — called when the form is submitted
  const handleRegister = async () => {
    // Basic client-side validation before sending to backend
    if (!name || !email || !password || !confirmPassword) {
      setError('Please fill in all fields.');
      return;
    }

    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);  // show loading state
    setError('');      // clear old errors

    try {
      const response = await api.post('/api/register', { name, email, password });

      if (response.data?.token && response.data?.user && typeof login === 'function') {
        const nextUrl = redirectTarget
          ? `/edit-profile?onboarding=true&redirect=${encodeURIComponent(redirectTarget)}`
          : '/edit-profile?onboarding=true';
        login(response.data.user, response.data.token);
        navigate(nextUrl, { replace: true });
        return;
      }

      // Fallback redirect if no token was issued
      setSuccess(`Account created! Your Health ID is: ${response.data.healthId}. Redirecting to login...`);
      setTimeout(() => {
        navigate('/login');
      }, 2500);

    } catch (error) {
      // The backend sends error messages in error.response.data.message
      setError(error.response?.data?.message || 'Something went wrong. Please try again.');
    }

    setLoading(false);
  }


  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-back-row">
          <BackButton fallbackTo="/" />
        </div>

        {/* Header */}
        <div className="auth-header">
          <Link to="/" className="auth-logo">
            <img src="/logo_cross.png" alt="Life Link Logo" className="auth-logo-img" />
            <span>Life Link</span>
          </Link>
          <span className="step-badge" style={{ display: 'inline-block', marginBottom: '8px', padding: '4px 10px', borderRadius: '999px', background: '#e6f4f9', color: '#018ABE', fontSize: '0.78rem', fontWeight: 700 }}>
            Step 1 of 2 • Account & Health ID
          </span>
          <h1>Create your profile</h1>
          <p>Get your Health ID first, then optionally add your medical & lifestyle profile in Step 2</p>
        </div>

        {/* Error / Success messages */}
        {error   && <div className="error-message">{error}</div>}
        {success && <div className="success-message">{success}</div>}

        {/* Registration Form */}
        <div className="auth-form">

          <div className="form-group">
            <label>Full Name</label>
            <input
              type="text"
              className="form-input"
              placeholder="e.g. Rahul Sharma"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label>Email Address</label>
            <input
              type="email"
              className="form-input"
              placeholder="e.g. rahul@email.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label>Enter password</label>
            <input
              type="password"
              className="form-input"
              placeholder="Enter password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label>Confirm password</label>
            <input
              type="password"
              className="form-input"
              placeholder="Confirm password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
            />
          </div>

          <button
            className="btn-primary auth-submit-btn"
            onClick={handleRegister}
            disabled={loading}
          >
            {loading ? 'Creating Account...' : 'Create Account'}
          </button>

        </div>

        {/* Link to login page */}
        <div className="auth-footer">
          <div className="auth-footer-row">
            <span>Already have a patient account?</span>
            <Link to="/login">Login here</Link>
          </div>
          <div className="auth-footer-row">
            <span>Doctor onboarding?</span>
            <Link to="/doctor/register">Register as a doctor</Link>
          </div>
        </div>

      </div>
    </div>
  )
}
