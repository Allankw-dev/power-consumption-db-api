// Error handling helpers.
//
// Raw database error messages can reveal table names, constraints and query details, so they are
// logged on the server and replaced with a generic message for the client. The one exception is
// SQLSTATE P0001: that is a RAISE EXCEPTION from our own triggers (e.g. "voltage out of plausible
// range"), whose text we wrote for API users.

function sendDbError(res, err) {
  const code = err && typeof err.code === 'string' ? err.code : '';

  if (code === 'P0001') return res.status(400).json({ error: err.message });
  if (code === '23505') return res.status(409).json({ error: 'That record already exists' });
  if (code === '23503') return res.status(409).json({ error: 'The request conflicts with related data' });
  // 22xxx = bad data (wrong type, out of range, bad date); 23502/23514 = NOT NULL / CHECK violation.
  if (code.startsWith('22') || code === '23502' || code === '23514') {
    return res.status(400).json({ error: 'Invalid input' });
  }

  console.error(err);
  return res.status(500).json({ error: 'Internal server error' });
}

// router.param('id', validateIdParam): reject non-numeric ids before they reach the database.
function validateIdParam(req, res, next, value) {
  if (!/^[0-9]{1,18}$/.test(String(value))) {
    return res.status(400).json({ error: 'id must be a positive integer' });
  }
  return next();
}

module.exports = { sendDbError, validateIdParam };
