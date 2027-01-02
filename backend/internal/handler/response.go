package handler

import (
	"bytes"
	"encoding/json"
	"io"
	"mime"
	"net/url"
	"strings"

	"bucket-list/backend/internal/model"

	"github.com/gofiber/fiber/v3"
	"github.com/google/uuid"
)

func SendError(c fiber.Ctx, err error) error {
	c.Set("Cache-Control", "no-store")
	pf, ok := model.IsPublicFault(err)
	if !ok {
		pf = model.Fault("INTERNAL_ERROR")
	}
	if pf.Code == "FILE_PROCESSING_BUSY" {
		c.Set("Retry-After", "5")
	}
	return c.Status(pf.Status).JSON(fiber.Map{
		"error": pf,
	})
}

func HasMediaType(c fiber.Ctx, allowed ...string) bool {
	raw := strings.TrimSpace(c.Get("Content-Type"))
	if raw == "" {
		return false
	}
	mediaType, _, err := mime.ParseMediaType(raw)
	if err != nil {
		return false
	}
	mediaType = strings.ToLower(mediaType)
	for _, a := range allowed {
		if mediaType == strings.ToLower(a) {
			return true
		}
	}
	return false
}

func IsUUIDv4(raw string) bool {
	u, err := uuid.Parse(raw)
	return err == nil && u.Version() == 4 && strings.EqualFold(u.String(), raw)
}

func CheckJSONBodyLimit(raw []byte, limit int) error {
	if limit > 0 && len(raw) > limit {
		return model.Fault("PAYLOAD_TOO_LARGE")
	}
	return nil
}

// DecodeStrictJSON enforces a single JSON object containing strictly the expectedKeys
// (all required), rejecting unknown/extra/missing keys and trailing tokens.
func DecodeStrictJSON(raw []byte, dst any, expectedKeys []string) error {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return model.Fault("INVALID_REQUEST")
	}

	var obj map[string]json.RawMessage
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&obj); err != nil {
		return model.Fault("INVALID_REQUEST")
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		return model.Fault("INVALID_REQUEST")
	}

	if expectedKeys != nil {
		if len(obj) != len(expectedKeys) {
			return model.Fault("INVALID_REQUEST")
		}
		for _, k := range expectedKeys {
			if _, ok := obj[k]; !ok {
				return model.Fault("INVALID_REQUEST")
			}
		}
	}

	if dst != nil {
		dec2 := json.NewDecoder(bytes.NewReader(trimmed))
		dec2.DisallowUnknownFields()
		if err := dec2.Decode(dst); err != nil {
			return model.Fault("INVALID_REQUEST")
		}
	}
	return nil
}

func pathParamID(c fiber.Ctx) string {
	raw := c.Params("id")
	decoded, err := url.PathUnescape(raw)
	if err != nil {
		return raw
	}
	return decoded
}

func queryParamsMap(c fiber.Ctx) map[string]string {
	out := make(map[string]string)
	for k, v := range c.Queries() {
		out[k] = v
	}
	return out
}
