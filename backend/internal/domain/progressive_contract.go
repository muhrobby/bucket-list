package domain

import (
	"strings"

	"bucket-list/backend/internal/model"
)

type FeedbackFieldIssue struct {
	Field   string
	Code    string
	Message string
}

// CollectFeedbackIssues validates the 8 editable columns (H..O) of a Progressive v2 workbook row.
// Returns (nil, nil) if all 8 cells are blank (unfilled row).
// Returns (normalized, nil) if valid, or (nil, issues) with Indonesian error messages.
func CollectFeedbackIssues(raw [8]string, options *model.FeedbackOptionsSnapshot) (*NormalizedFeedback, []FeedbackFieldIssue) {
	allBlank := true
	for i := range raw {
		if strings.TrimSpace(raw[i]) != "" {
			allBlank = false
			break
		}
	}
	if allBlank {
		return nil, nil
	}

	tpLabel := strings.TrimSpace(raw[0])
	qtyTP := strings.TrimSpace(raw[1])
	articleDoc := strings.TrimSpace(raw[2])
	reasonLabel := strings.TrimSpace(raw[3])
	receipt := strings.TrimSpace(raw[4])
	prevDest := strings.TrimSpace(raw[5])
	prevDoc := strings.TrimSpace(raw[6])
	detailReason := strings.TrimSpace(raw[7])

	var issues []FeedbackFieldIssue
	var tpOpt *model.FeedbackOption
	for i := range options.TPSlocs {
		if options.TPSlocs[i].Label == tpLabel {
			tpOpt = &options.TPSlocs[i]
			break
		}
	}
	if tpOpt == nil {
		issues = append(issues, FeedbackFieldIssue{Field: "tpSloc", Code: "INVALID_TP_SLOC", Message: "TP Sloc wajib dipilih dari daftar."})
		return nil, issues
	}

	if tpOpt.Kind == "TP" {
		if !ValidPositiveDecimal(qtyTP) {
			issues = append(issues, FeedbackFieldIssue{Field: "qtyTp", Code: "INVALID_QTY_TP", Message: "Qty TP wajib angka positif."})
		}
		if len(qtyTP) > 32 {
			issues = append(issues, FeedbackFieldIssue{Field: "qtyTp", Code: "MAX_LENGTH", Message: "Qty TP maksimal 32 karakter."})
		}
		if articleDoc == "" {
			issues = append(issues, FeedbackFieldIssue{Field: "articleDocument", Code: "REQUIRED", Message: "No. Article Document wajib diisi."})
		} else if len(articleDoc) > 256 {
			issues = append(issues, FeedbackFieldIssue{Field: "articleDocument", Code: "MAX_LENGTH", Message: "No. Article Document maksimal 256 karakter."})
		}
		if reasonLabel != "" || receipt != "" || prevDest != "" || prevDoc != "" || detailReason != "" {
			issues = append(issues, FeedbackFieldIssue{Field: "reason", Code: "FORBIDDEN_FIELD", Message: "Kolom Tidak di TP harus kosong untuk pilihan TP."})
		}
		if len(issues) > 0 {
			return nil, issues
		}
		return &NormalizedFeedback{
			TPSlocID:        tpOpt.ID,
			TPSlocLabel:     tpOpt.Label,
			TPSlocKind:      tpOpt.Kind,
			QtyTP:           qtyTP,
			ArticleDocument: articleDoc,
		}, nil
	}

	// NOT_TP
	if qtyTP != "" || articleDoc != "" {
		issues = append(issues, FeedbackFieldIssue{Field: "qtyTp", Code: "FORBIDDEN_FIELD", Message: "Qty TP dan No. Article Document harus kosong untuk Tidak di TP."})
	}
	var reasonOpt *model.FeedbackOption
	for i := range options.Reasons {
		if options.Reasons[i].Label == reasonLabel {
			reasonOpt = &options.Reasons[i]
			break
		}
	}
	if reasonOpt == nil {
		issues = append(issues, FeedbackFieldIssue{Field: "reason", Code: "INVALID_REASON", Message: "Reason Tidak di TP wajib dipilih dari daftar."})
		return nil, issues
	}

	if len(detailReason) > 2000 {
		issues = append(issues, FeedbackFieldIssue{Field: "detailReason", Code: "MAX_LENGTH", Message: "Detail Reason maksimal 2000 karakter."})
	}
	switch reasonOpt.Kind {
	case "SOLD":
		if receipt == "" {
			issues = append(issues, FeedbackFieldIssue{Field: "receipt", Code: "REQUIRED", Message: "Receipt wajib diisi untuk alasan Sudah terjual."})
		} else if len(receipt) > 256 {
			issues = append(issues, FeedbackFieldIssue{Field: "receipt", Code: "MAX_LENGTH", Message: "Receipt maksimal 256 karakter."})
		}
		if prevDest != "" || prevDoc != "" {
			issues = append(issues, FeedbackFieldIssue{Field: "previousDestination", Code: "FORBIDDEN_FIELD", Message: "Kolom TP sebelumnya harus kosong."})
		}
	case "PREVIOUS_TP":
		if prevDest == "" {
			issues = append(issues, FeedbackFieldIssue{Field: "previousDestination", Code: "REQUIRED", Message: "Tujuan TP sebelumnya wajib diisi."})
		} else if len(prevDest) > 256 {
			issues = append(issues, FeedbackFieldIssue{Field: "previousDestination", Code: "MAX_LENGTH", Message: "Tujuan TP sebelumnya maksimal 256 karakter."})
		}
		if prevDoc == "" {
			issues = append(issues, FeedbackFieldIssue{Field: "previousDocument", Code: "REQUIRED", Message: "Dokumen TP sebelumnya wajib diisi."})
		} else if len(prevDoc) > 256 {
			issues = append(issues, FeedbackFieldIssue{Field: "previousDocument", Code: "MAX_LENGTH", Message: "Dokumen TP sebelumnya maksimal 256 karakter."})
		}
		if receipt != "" {
			issues = append(issues, FeedbackFieldIssue{Field: "receipt", Code: "FORBIDDEN_FIELD", Message: "Receipt harus kosong untuk alasan Sudah di TP sebelumnya."})
		}
	case "OTHER":
		if detailReason == "" {
			issues = append(issues, FeedbackFieldIssue{Field: "detailReason", Code: "REQUIRED", Message: "Detail Reason wajib diisi untuk alasan Lainnya."})
		}
		if receipt != "" || prevDest != "" || prevDoc != "" {
			issues = append(issues, FeedbackFieldIssue{Field: "receipt", Code: "FORBIDDEN_FIELD", Message: "Kolom Receipt dan TP sebelumnya harus kosong."})
		}
	default: // GENERAL
		if receipt != "" || prevDest != "" || prevDoc != "" {
			issues = append(issues, FeedbackFieldIssue{Field: "receipt", Code: "FORBIDDEN_FIELD", Message: "Kolom Receipt dan TP sebelumnya harus kosong."})
		}
	}

	if len(issues) > 0 {
		return nil, issues
	}
	return &NormalizedFeedback{
		TPSlocID:         tpOpt.ID,
		TPSlocLabel:      tpOpt.Label,
		TPSlocKind:       tpOpt.Kind,
		ReasonID:         reasonOpt.ID,
		ReasonLabel:      reasonOpt.Label,
		ReasonKind:       reasonOpt.Kind,
		Receipt:          receipt,
		PreviousDest:     prevDest,
		PreviousDocument: prevDoc,
		DetailReason:     detailReason,
	}, nil
}

func formatFeedbackIssues(issues []FeedbackFieldIssue) string {
	if len(issues) == 0 {
		return ""
	}
	parts := make([]string, len(issues))
	for i, iss := range issues {
		parts[i] = iss.Message
	}
	return strings.Join(parts, "; ")
}
