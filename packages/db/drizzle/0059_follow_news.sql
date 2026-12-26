CREATE TABLE "follow_news_positions" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"seen_seq" bigint NOT NULL,
	"read_seq" bigint NOT NULL,
	CONSTRAINT "follow_news_positions_read_is_seen" CHECK ("follow_news_positions"."read_seq" <= "follow_news_positions"."seen_seq")
);
