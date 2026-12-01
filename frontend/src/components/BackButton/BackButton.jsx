import { useNavigate } from 'react-router-dom';
import './BackButton.css';

export function BackButton({ fallbackTo = '/', label = 'Back', onClick, className = '' }) {
    const navigate = useNavigate();

    const handleClick = (e) => {
        if (onClick) {
            onClick(e);
            return;
        }
        if (window.history.length > 1) {
            navigate(-1);
        } else {
            navigate(fallbackTo);
        }
    };

    return (
        <button
            type="button"
            className={`lifelink-back-btn ${className}`.trim()}
            onClick={handleClick}
            aria-label={label}
        >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M19 12H5" />
                <polyline points="12 19 5 12 12 5" />
            </svg>
            <span>{label}</span>
        </button>
    );
}
