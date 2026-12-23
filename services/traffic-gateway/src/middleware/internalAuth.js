function getInternalSecret() {
  const nodeEnv = process.env.NODE_ENV || 'development';
  return (
    process.env.INTERNAL_SERVICE_SECRET ||
    (nodeEnv !== 'production' ? 'edupulse-internal-dev-secret' : '')
  );
}

/**
 * Middleware enforcing X-Internal-Service-Token on all /internal/* routes.
 */
function internalAuth(req, res, next) {
  const secret = getInternalSecret();
  if (!secret || secret.length < 16) {
    return res.status(500).json({ error: 'Internal service authentication is not configured' });
  }
  const tokenHeader = req.headers['x-internal-service-token'];
  if (!tokenHeader || tokenHeader !== secret) {
    return res.status(401).json({ error: 'Unauthorized: Invalid internal service token' });
  }
  return next();
}

module.exports = {
  getInternalSecret,
  internalAuth,
};
