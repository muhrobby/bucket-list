package google

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"bucket-list/backend/internal/config"

	"golang.org/x/oauth2/google"
	"golang.org/x/oauth2/jwt"
	"google.golang.org/api/option"
	"google.golang.org/api/sheets/v4"
)

type SheetsClient interface {
	ReadMasterAuth(ctx context.Context) (userRows, roleRows, storeRows [][]string, err error)
	ReadBucketSource(ctx context.Context) (dataRows, inputRows [][]string, err error)
	ReadFeedbackOptions(ctx context.Context) (tpRows, reasonRows [][]string, err error)
	ReadBucketAndOptions(ctx context.Context) (dataRows, inputRows, tpRows, reasonRows [][]string, err error)
	ReadAuditJournal(ctx context.Context) ([][]string, error)
	GetSpreadsheetSheetIDs(ctx context.Context) (map[string]int64, error)
	BatchUpdate(ctx context.Context, req *sheets.BatchUpdateSpreadsheetRequest) error
	ReadSourceDataRows(ctx context.Context) ([][]string, error)
	AppendSourceDataRows(ctx context.Context, rows [][]string) error
}

type Client struct {
	cfg       *config.Config
	authSvc   *sheets.Service
	bucketSvc *sheets.Service
}

func NewClient(ctx context.Context, cfg *config.Config) (*Client, error) {
	authJWT := &jwt.Config{
		Email:      cfg.GoogleServiceAccountEmail,
		PrivateKey: []byte(cfg.GooglePrivateKey),
		Scopes:     []string{sheets.SpreadsheetsReadonlyScope},
		TokenURL:   google.JWTTokenURL,
	}
	authHTTP := authJWT.Client(ctx)
	authHTTP.Timeout = cfg.SheetsTimeout

	authSvc, err := sheets.NewService(ctx, option.WithHTTPClient(authHTTP))
	if err != nil {
		return nil, fmt.Errorf("create auth sheets service: %w", err)
	}

	bucketJWT := &jwt.Config{
		Email:      cfg.GoogleServiceAccountEmail,
		PrivateKey: []byte(cfg.GooglePrivateKey),
		Scopes:     []string{sheets.SpreadsheetsScope},
		TokenURL:   google.JWTTokenURL,
	}
	bucketHTTP := bucketJWT.Client(ctx)
	// Default Go http.Client does not retry POST requests on 5xx/timeout.
	bucketHTTP.Timeout = cfg.SheetsTimeout

	bucketSvc, err := sheets.NewService(ctx, option.WithHTTPClient(bucketHTTP))
	if err != nil {
		return nil, fmt.Errorf("create bucket sheets service: %w", err)
	}

	return &Client{
		cfg:       cfg,
		authSvc:   authSvc,
		bucketSvc: bucketSvc,
	}, nil
}

func NewClientWithServices(cfg *config.Config, authSvc, bucketSvc *sheets.Service) *Client {
	return &Client{
		cfg:       cfg,
		authSvc:   authSvc,
		bucketSvc: bucketSvc,
	}
}

// SafeCellValue neutralizes spreadsheet formula injection prefixes by prepending
// a literal apostrophe when raw or left-trimmed text starts with =, +, -, @, \t, or \r.
func SafeCellValue(s string) string {
	if s == "" {
		return ""
	}
	if isFormulaStarter(s[0]) {
		return "'" + s
	}
	trimmed := strings.TrimLeft(s, " ")
	if trimmed != "" && isFormulaStarter(trimmed[0]) {
		return "'" + s
	}
	return s
}

func isFormulaStarter(b byte) bool {
	return b == '=' || b == '+' || b == '-' || b == '@' || b == '\t' || b == '\r'
}

func QuoteSheetRange(sheetName, colRange string) string {
	escaped := strings.ReplaceAll(sheetName, "'", "''")
	return "'" + escaped + "'!" + colRange
}

func (c *Client) withTimeout(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(ctx, c.cfg.SheetsTimeout)
}

func (c *Client) batchGet(ctx context.Context, svc *sheets.Service, spreadsheetID string, ranges ...string) ([][][]string, error) {
	rctx, cancel := c.withTimeout(ctx)
	defer cancel()

	resp, err := svc.Spreadsheets.Values.BatchGet(spreadsheetID).
		Ranges(ranges...).
		ValueRenderOption("FORMATTED_VALUE").
		Context(rctx).
		Do()
	if err != nil {
		return nil, err
	}
	if len(resp.ValueRanges) != len(ranges) {
		return nil, fmt.Errorf("expected %d value ranges, got %d", len(ranges), len(resp.ValueRanges))
	}
	out := make([][][]string, len(ranges))
	for i, vr := range resp.ValueRanges {
		matrix, err := toStringMatrix(vr.Values)
		if err != nil {
			return nil, fmt.Errorf("range %d: %w", i, err)
		}
		out[i] = matrix
	}
	return out, nil
}

func toStringMatrix(values [][]any) ([][]string, error) {
	if len(values) == 0 {
		return nil, nil
	}
	rows := make([][]string, len(values))
	for r, rawRow := range values {
		row := make([]string, len(rawRow))
		for c, cell := range rawRow {
			switch v := cell.(type) {
			case nil:
				row[c] = ""
			case string:
				row[c] = v
			default:
				return nil, fmt.Errorf("unexpected non-string cell at row %d col %d: %T", r+1, c+1, cell)
			}
		}
		rows[r] = row
	}
	return rows, nil
}

func (c *Client) ReadMasterAuth(ctx context.Context) ([][]string, [][]string, [][]string, error) {
	s := c.cfg.AuthSheets
	res, err := c.batchGet(
		ctx,
		c.authSvc,
		s.SpreadsheetID,
		QuoteSheetRange(s.UserSheet, "A:ZZ"),
		QuoteSheetRange(s.RoleSheet, "A:ZZ"),
		QuoteSheetRange(s.StoreSheet, "A:ZZ"),
	)
	if err != nil {
		return nil, nil, nil, err
	}
	return res[0], res[1], res[2], nil
}

func (c *Client) ReadBucketSource(ctx context.Context) ([][]string, [][]string, error) {
	s := c.cfg.BucketSheets
	res, err := c.batchGet(
		ctx,
		c.bucketSvc,
		s.SpreadsheetID,
		QuoteSheetRange(s.DataSheet, "A:T"),
		QuoteSheetRange(s.InputSheet, "A:T"),
	)
	if err != nil {
		return nil, nil, err
	}
	return res[0], res[1], nil
}

func (c *Client) ReadFeedbackOptions(ctx context.Context) ([][]string, [][]string, error) {
	s := c.cfg.BucketSheets
	res, err := c.batchGet(
		ctx,
		c.bucketSvc,
		s.SpreadsheetID,
		QuoteSheetRange(s.TPSheet, "A:B"),
		QuoteSheetRange(s.ReasonSheet, "A:B"),
	)
	if err != nil {
		return nil, nil, err
	}
	return res[0], res[1], nil
}

// ReadBucketAndOptions fetches Data, Input, TP, and Reason in a single HTTP batchGet.
func (c *Client) ReadBucketAndOptions(ctx context.Context) ([][]string, [][]string, [][]string, [][]string, error) {
	s := c.cfg.BucketSheets
	res, err := c.batchGet(
		ctx,
		c.bucketSvc,
		s.SpreadsheetID,
		QuoteSheetRange(s.DataSheet, "A:T"),
		QuoteSheetRange(s.InputSheet, "A:T"),
		QuoteSheetRange(s.TPSheet, "A:B"),
		QuoteSheetRange(s.ReasonSheet, "A:B"),
	)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	return res[0], res[1], res[2], res[3], nil
}

func (c *Client) ReadAuditJournal(ctx context.Context) ([][]string, error) {
	s := c.cfg.BucketSheets
	res, err := c.batchGet(
		ctx,
		c.bucketSvc,
		s.SpreadsheetID,
		QuoteSheetRange(s.AuditSheet, "A:J"),
	)
	if err != nil {
		return nil, err
	}
	return res[0], nil
}

func (c *Client) GetSpreadsheetSheetIDs(ctx context.Context) (map[string]int64, error) {
	rctx, cancel := c.withTimeout(ctx)
	defer cancel()

	meta, err := c.bucketSvc.Spreadsheets.Get(c.cfg.BucketSheets.SpreadsheetID).
		Fields("sheets.properties(sheetId,title)").
		Context(rctx).
		Do()
	if err != nil {
		return nil, err
	}
	ids := make(map[string]int64, len(meta.Sheets))
	for _, sh := range meta.Sheets {
		if sh.Properties != nil {
			ids[sh.Properties.Title] = sh.Properties.SheetId
		}
	}
	return ids, nil
}

func (c *Client) BatchUpdate(ctx context.Context, req *sheets.BatchUpdateSpreadsheetRequest) error {
	rctx, cancel := c.withTimeout(ctx)
	defer cancel()

	_, err := c.bucketSvc.Spreadsheets.BatchUpdate(c.cfg.BucketSheets.SpreadsheetID, req).
		Context(rctx).
		Do()
	return err
}

func (c *Client) ReadSourceDataRows(ctx context.Context) ([][]string, error) {
	s := c.cfg.BucketSheets
	res, err := c.batchGet(
		ctx,
		c.bucketSvc,
		s.SpreadsheetID,
		QuoteSheetRange(s.DataSheet, "A:T"),
	)
	if err != nil {
		return nil, err
	}
	return res[0], nil
}

func (c *Client) AppendSourceDataRows(ctx context.Context, rows [][]string) error {
	if len(rows) == 0 {
		return nil
	}
	rctx, cancel := c.withTimeout(ctx)
	defer cancel()

	values := make([][]any, len(rows))
	for r, row := range rows {
		if len(row) != 20 {
			return fmt.Errorf("source append row %d must have 20 columns, got %d", r+1, len(row))
		}
		cells := make([]any, 20)
		for col, v := range row {
			cells[col] = SafeCellValue(v)
		}
		values[r] = cells
	}

	target := QuoteSheetRange(c.cfg.BucketSheets.DataSheet, "A:A")
	_, err := c.bucketSvc.Spreadsheets.Values.Append(
		c.cfg.BucketSheets.SpreadsheetID,
		target,
		&sheets.ValueRange{Values: values},
	).
		ValueInputOption("RAW").
		InsertDataOption("INSERT_ROWS").
		Context(rctx).
		Do()
	return err
}

var _ SheetsClient = (*Client)(nil)
var _ = http.Client{}
