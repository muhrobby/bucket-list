package domain

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"bucket-list/backend/internal/config"
	"bucket-list/backend/internal/google"
	"bucket-list/backend/internal/model"
	"bucket-list/backend/internal/storage"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
	"google.golang.org/api/sheets/v4"
)

type statefulWriterSheets struct {
	dataRows      [][]string
	inputRows     [][]string
	auditRows     [][]string
	sheetIDs      map[string]int64
	batchCalls    int
	failBatchAt   int // 1-indexed call number to fail
	corruptVerify bool
}

func (s *statefulWriterSheets) ReadMasterAuth(context.Context) ([][]string, [][]string, [][]string, error) {
	return nil, nil, nil, nil
}
func (s *statefulWriterSheets) ReadBucketSource(context.Context) ([][]string, [][]string, error) {
	return cloneMatrix(s.dataRows), cloneMatrix(s.inputRows), nil
}
func (s *statefulWriterSheets) ReadFeedbackOptions(context.Context) ([][]string, [][]string, error) {
	return nil, nil, nil
}
func (s *statefulWriterSheets) ReadBucketAndOptions(context.Context) ([][]string, [][]string, [][]string, [][]string, error) {
	return cloneMatrix(s.dataRows), cloneMatrix(s.inputRows), nil, nil, nil
}
func (s *statefulWriterSheets) ReadAuditJournal(context.Context) ([][]string, error) {
	return cloneMatrix(s.auditRows), nil
}
func (s *statefulWriterSheets) GetSpreadsheetSheetIDs(context.Context) (map[string]int64, error) {
	return s.sheetIDs, nil
}
func (s *statefulWriterSheets) ReadSourceDataRows(context.Context) ([][]string, error) {
	return cloneMatrix(s.dataRows), nil
}
func (s *statefulWriterSheets) AppendSourceDataRows(context.Context, [][]string) error { return nil }

func (s *statefulWriterSheets) BatchUpdate(_ context.Context, req *sheets.BatchUpdateSpreadsheetRequest) error {
	s.batchCalls++
	if s.failBatchAt > 0 && s.batchCalls == s.failBatchAt {
		return errors.New("simulated network timeout")
	}
	idToName := make(map[int64]string)
	for name, id := range s.sheetIDs {
		idToName[id] = name
	}
	for _, r := range req.Requests {
		if r.AppendCells != nil {
			target := idToName[r.AppendCells.SheetId]
			for _, rowData := range r.AppendCells.Rows {
				row := make([]string, len(rowData.Values))
				for i, c := range rowData.Values {
					if c.UserEnteredValue != nil && c.UserEnteredValue.StringValue != nil {
						row[i] = *c.UserEnteredValue.StringValue
					}
				}
				switch target {
				case "Bucket List Input":
					s.inputRows = append(s.inputRows, row)
				case "Bucket List Audit":
					s.auditRows = append(s.auditRows, row)
				}
			}
		}
		if r.UpdateCells != nil && r.UpdateCells.Start != nil {
			target := idToName[r.UpdateCells.Start.SheetId]
			rowIdx := int(r.UpdateCells.Start.RowIndex)
			colIdx := int(r.UpdateCells.Start.ColumnIndex)
			var table *[][]string
			switch target {
			case "Bucket List Data":
				table = &s.dataRows
			case "Bucket List Audit":
				table = &s.auditRows
			}
			if table != nil && rowIdx < len(*table) {
				for offset, rowData := range r.UpdateCells.Rows {
					ri := rowIdx + offset
					if ri >= len(*table) {
						continue
					}
					for co, c := range rowData.Values {
						ci := colIdx + co
						for len((*table)[ri]) <= ci {
							(*table)[ri] = append((*table)[ri], "")
						}
						val := ""
						if c.UserEnteredValue != nil && c.UserEnteredValue.StringValue != nil {
							val = *c.UserEnteredValue.StringValue
						}
						if s.corruptVerify && target == "Bucket List Data" && ci == 19 {
							val = ""
						}
						(*table)[ri][ci] = val
					}
				}
			}
		}
	}
	return nil
}

func cloneMatrix(in [][]string) [][]string {
	out := make([][]string, len(in))
	for i, r := range in {
		cp := make([]string, len(r))
		copy(cp, r)
		out[i] = cp
	}
	return out
}

func newTestWriterDeps(t *testing.T, sh *statefulWriterSheets) (*config.Config, *storage.Store, *SheetsFeedbackWriter) {
	t.Helper()
	mr := miniredis.RunT(t)
	cfg := &config.Config{
		RedisKeyPrefix: "bucket-list:",
		BucketSheets: config.BucketSheetsConfig{
			SpreadsheetID: "b1",
			DataSheet:     "Bucket List Data",
			InputSheet:    "Bucket List Input",
			TPSheet:       "TP",
			ReasonSheet:   "Reason",
			AuditSheet:    "Bucket List Audit",
		},
	}
	client := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = client.Close() })
	store := storage.NewStoreWithClient(cfg, client)
	return cfg, store, NewSheetsFeedbackWriter(cfg, sh, store)
}

func makeTestSheetsFixture() *statefulWriterSheets {
	return &statefulWriterSheets{
		sheetIDs: map[string]int64{
			"Bucket List Data":  1,
			"Bucket List Input": 2,
			"Bucket List Audit": 3,
		},
		dataRows: [][]string{
			DataHeaders,
			makeDataRow("1", "11/21/2026 10:00:00", "S1", "Store 1", "INV-1", "SKU1", "Item 1", "Kosong", "1", "Not Done", "S1:SKU1:24-11-2026", "Batch : 24-11-2026", "KD-1", ""),
			makeDataRow("2", "11/21/2026 11:00:00", "S1", "Store 1", "INV-2", "SKU2", "Item 2", "Kosong", "2", "Not Done", "S1:SKU2:24-11-2026", "Batch : 24-11-2026", "KD-2", ""),
		},
		inputRows: [][]string{InputHeaders},
		auditRows: [][]string{AuditHeaders},
	}
}

func makePlan(opID, groupID string, rowIdx int, sourceID, keyD, sku, payloadHash string, snap *model.BucketSnapshot) WritePlan {
	var rows []model.BucketDataRow
	for _, r := range snap.DataRows {
		if r.GroupID == groupID {
			rows = append(rows, r)
		}
	}
	return WritePlan{
		OperationID:   opID,
		GroupID:       groupID,
		ActorID:       "u1",
		Pic:           "1001",
		CreatedAt:     "12/5/2026 9:00:00",
		SourceVersion: SourceVersion(rows),
		SourceIDs:     []string{sourceID},
		RowIndices:    []int{rowIdx},
		PayloadHash:   payloadHash,
		InputCells: []string{
			groupID, keyD, "Batch : 24-11-2026", "Not Done", "S1", "INV-1", sku, "Item", "1", "Kosong",
			"1001 (Barang Rusak/ADF)", "1", "=DOC-1", "", "", "", "", "", "1001", "12/5/2026 9:00:00",
		},
	}
}

func TestWriterCommitSingleAndFormulaGuard(t *testing.T) {
	sh := makeTestSheetsFixture()
	_, store, writer := newTestWriterDeps(t, sh)
	snap, _ := ParseBucketSource(sh.dataRows, sh.inputRows)

	res, err := writer.Commit(context.Background(), func(context.Context) (*WritePlan, error) {
		p := makePlan("", "S1:SKU1:24-11-2026", 2, "1", "KD-1", "SKU1", strings.Repeat("a", 64), snap)
		return &p, nil
	})
	if err != nil {
		t.Fatalf("Commit failed: %v", err)
	}
	if res.Replayed || res.Feedback == nil {
		t.Fatalf("unexpected result: %+v", res)
	}
	// 1 PREPARED batch + 1 atomic business batch = 2 total
	if sh.batchCalls != 2 {
		t.Fatalf("expected 2 batchUpdate calls, got %d", sh.batchCalls)
	}
	// Formula cell neutralized in Input sheet
	if got := sh.inputRows[1][12]; got != google.SafeCellValue("=DOC-1") {
		t.Fatalf("expected formula cell neutralized, got %q", got)
	}
	// Data row marked Done + NO
	if sh.dataRows[1][13] != "Done" || sh.dataRows[1][19] != "NO" {
		t.Fatalf("expected Data row 1 Done/NO, got %q/%q", sh.dataRows[1][13], sh.dataRows[1][19])
	}
	// Audit row marked COMMITTED
	if sh.auditRows[1][9] != "COMMITTED" {
		t.Fatalf("expected audit state COMMITTED, got %q", sh.auditRows[1][9])
	}
	// Lock released
	owner, _ := store.LockOwner(context.Background(), writer.lockKey())
	if owner != "" {
		t.Fatalf("expected writer lock released, got %q", owner)
	}
}

func TestWriterCommitManyAndReplay(t *testing.T) {
	sh := makeTestSheetsFixture()
	_, _, writer := newTestWriterDeps(t, sh)
	snap, _ := ParseBucketSource(sh.dataRows, sh.inputRows)
	opID := "op-batch-1"
	p1 := makePlan(opID+":0", "S1:SKU1:24-11-2026", 2, "1", "KD-1", "SKU1", strings.Repeat("a", 64), snap)
	p2 := makePlan(opID+":1", "S1:SKU2:24-11-2026", 3, "2", "KD-2", "SKU2", strings.Repeat("b", 64), snap)

	res, err := writer.CommitMany(context.Background(), opID, func(context.Context) ([]WritePlan, error) {
		return []WritePlan{p1, p2}, nil
	}, nil)
	if err != nil {
		t.Fatalf("CommitMany failed: %v", err)
	}
	if len(res.Feedbacks) != 2 || res.Replayed {
		t.Fatalf("unexpected CommitMany result: %+v", res)
	}
	if sh.batchCalls != 2 {
		t.Fatalf("expected 1 PREPARED + 1 business batchUpdate, got %d", sh.batchCalls)
	}

	// Replay returns original committed feedbacks without writing again
	replayRes, err := writer.CommitMany(context.Background(), opID, func(context.Context) ([]WritePlan, error) {
		t.Fatal("preparePlansFn must not run on committed replay")
		return nil, nil
	}, nil)
	if err != nil || !replayRes.Replayed || len(replayRes.Feedbacks) != 2 {
		t.Fatalf("expected committed replay, got %+v err=%v", replayRes, err)
	}
	if sh.batchCalls != 2 {
		t.Fatalf("replay must not trigger additional batchUpdate, got %d", sh.batchCalls)
	}
}

func TestWriterPreflightLimitsAndForeignUnresolved(t *testing.T) {
	sh := makeTestSheetsFixture()
	_, _, writer := newTestWriterDeps(t, sh)
	snap, _ := ParseBucketSource(sh.dataRows, sh.inputRows)

	// Exceeding MaxBatchGroups rejected BEFORE any PREPARED write
	tooMany := make([]WritePlan, MaxBatchGroups+1)
	for i := range tooMany {
		p := makePlan(fmt.Sprintf("op:%d", i), fmt.Sprintf("G%d", i), i+2, fmt.Sprintf("%d", i), "KD", "SKU", strings.Repeat("a", 64), snap)
		tooMany[i] = p
	}
	_, err := writer.CommitMany(context.Background(), "op", func(context.Context) ([]WritePlan, error) {
		return tooMany, nil
	}, nil)
	if pf, ok := model.IsPublicFault(err); !ok || pf.Code != "BATCH_LIMIT_EXCEEDED" || sh.batchCalls != 0 {
		t.Fatalf("expected BATCH_LIMIT_EXCEEDED with 0 writes, got err=%v calls=%d", err, sh.batchCalls)
	}

	// Foreign PREPARED entry blocks new writes fail-closed
	srcIDs, _ := json.Marshal([]string{"1"})
	cells, _ := json.Marshal(make([]string, 20))
	sh.auditRows = append(sh.auditRows, []string{"foreign:0", "S1:SKU1:24-11-2026", "u9", "9999", "12/5/2026 8:00:00", strings.Repeat("c", 64), string(srcIDs), strings.Repeat("d", 64), string(cells), "PREPARED"})
	_, err = writer.Commit(context.Background(), func(context.Context) (*WritePlan, error) {
		p := makePlan("", "S1:SKU1:24-11-2026", 2, "1", "KD-1", "SKU1", strings.Repeat("a", 64), snap)
		return &p, nil
	})
	if pf, ok := model.IsPublicFault(err); !ok || pf.Code != "WRITE_UNCONFIRMED" || sh.batchCalls != 0 {
		t.Fatalf("expected WRITE_UNCONFIRMED on foreign PREPARED, got err=%v calls=%d", err, sh.batchCalls)
	}
}

func TestWriterBatchFailureNoRetryAndLockBusy(t *testing.T) {
	sh := makeTestSheetsFixture()
	sh.failBatchAt = 2 // Fail business batchUpdate
	_, store, writer := newTestWriterDeps(t, sh)
	snap, _ := ParseBucketSource(sh.dataRows, sh.inputRows)

	_, err := writer.Commit(context.Background(), func(context.Context) (*WritePlan, error) {
		p := makePlan("", "S1:SKU1:24-11-2026", 2, "1", "KD-1", "SKU1", strings.Repeat("a", 64), snap)
		return &p, nil
	})
	if pf, ok := model.IsPublicFault(err); !ok || pf.Code != "WRITE_UNCONFIRMED" {
		t.Fatalf("expected WRITE_UNCONFIRMED, got %v", err)
	}
	if sh.batchCalls != 2 {
		t.Fatalf("expected NO auto-retry (exact 2 calls), got %d", sh.batchCalls)
	}

	// Lock busy -> WRITE_BUSY
	ok, _ := store.AcquireLock(context.Background(), writer.lockKey(), "someone-else", time.Minute)
	if !ok {
		t.Fatal("failed to seed lock")
	}
	_, err = writer.Commit(context.Background(), func(context.Context) (*WritePlan, error) {
		t.Fatal("should not prepare when lock busy")
		return nil, nil
	})
	if pf, ok := model.IsPublicFault(err); !ok || pf.Code != "WRITE_BUSY" {
		t.Fatalf("expected WRITE_BUSY, got %v", err)
	}
}

func TestWriterInspectManyReadOnly(t *testing.T) {
	sh := makeTestSheetsFixture()
	_, store, writer := newTestWriterDeps(t, sh)
	snap, _ := ParseBucketSource(sh.dataRows, sh.inputRows)
	opID := "op-inspect"
	p1 := makePlan(opID+":0", "S1:SKU1:24-11-2026", 2, "1", "KD-1", "SKU1", strings.Repeat("a", 64), snap)

	// NOT_COMMITTED before write
	res, err := writer.InspectMany(context.Background(), InspectManyRequest{
		OperationID:  opID,
		ExpectedCount: 1,
		ActorID:      "u1",
		Pic:          "1001",
	})
	if err != nil || res.State != "NOT_COMMITTED" || sh.batchCalls != 0 {
		t.Fatalf("expected NOT_COMMITTED with 0 writes, got %+v err=%v", res, err)
	}
	owner, _ := store.LockOwner(context.Background(), writer.lockKey())
	if owner != "" {
		t.Fatalf("InspectMany must not acquire lock, owner=%q", owner)
	}

	// Commit then inspect -> COMMITTED
	_, err = writer.CommitMany(context.Background(), opID, func(context.Context) ([]WritePlan, error) {
		return []WritePlan{p1}, nil
	}, nil)
	if err != nil {
		t.Fatalf("CommitMany failed: %v", err)
	}
	res, err = writer.InspectMany(context.Background(), InspectManyRequest{
		OperationID:   opID,
		ExpectedCount: 1,
		ActorID:       "u1",
		Pic:           "1001",
	})
	if err != nil || res.State != "COMMITTED" || res.CommittedCount != 1 {
		t.Fatalf("expected COMMITTED, got %+v err=%v", res, err)
	}
}
