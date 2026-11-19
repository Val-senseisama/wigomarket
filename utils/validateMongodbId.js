const mongoose = require("mongoose");
const validateMongodbId = (id) => {
  const isValid = mongoose.Types.ObjectId.isValid(id);
  if (!isValid) {
    // statusCode is honored by middleware/errorHandler, so a malformed id is
    // the client's 400 rather than a server 500.
    const err = new Error("Invalid id");
    err.statusCode = 400;
    throw err;
  }
};
// Exported both ways on purpose: most call sites do
//   const validateMongodbId = require("...")
// but ~30 others destructure
//   const { validateMongodbId } = require("...")
// which silently yielded undefined and threw "is not a function" (HTTP 500)
// the moment the endpoint validated an id.
module.exports = validateMongodbId;
module.exports.validateMongodbId = validateMongodbId;
